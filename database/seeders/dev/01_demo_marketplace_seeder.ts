import { randomBytes, randomInt, randomUUID } from 'node:crypto'
import { chmod, mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import app from '@adonisjs/core/services/app'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import User from '#models/user'
import Shop from '#models/shop'
import { DEMO_EMAIL_DOMAIN } from '#modules/identity/queries'
import { replaceShippingRows } from '#modules/logistics/actions/shop_shipping'
import { offeredDistrictZones, shopShipping } from '#modules/logistics/queries'
import { encryptField } from '#modules/platform/crypto/field_encrypter'
import { holdsAcceptedAgreement } from '#modules/shops/queries'
import { DevSeeder } from '#database/support/dev_seeder'
import { UserFactory } from '#database/factories/user_factory'
import { FACTORY_AGREEMENT_VERSION, ShopFactory } from '#database/factories/shop_factory'
import { placeholderCiphertext } from '#database/factories/placeholder_ciphertext'

/*
 * The demo marketplace (docs/09 §8.8, docs/04 §20.3). Until sign-up, shop
 * approval and order placement exist, it writes its rows with the factories
 * (OD-59 amended 2026-11-22, docs/risks §2.3); it moves to the real actions
 * when they arrive. It creates:
 *
 * - the demo owner, manager and order fulfiller under `dev.dripnepal.invalid`,
 *   and the demo approver, recorded as the user who approved `demo-pasal`
 *   (it is not staff); no other user;
 * - the owner's active shop `demo-pasal`, with the manager and fulfiller as
 *   members, in `post` review mode like the R1-S owner's shop, so its drafts
 *   are published directly (docs/09 §9.8), and a second shop `demo-pasal-2`
 *   still in `pending_review`, both with a contact address under the same
 *   domain;
 * - what the active demo shop needs to publish a product and take an order:
 *   `post` review mode, an accepted seller agreement of the current version, and
 *   delivery to every district the platform offers (Rs 100 in the Kathmandu
 *   Valley, Rs 200 elsewhere), set only while the shop holds no coverage and no
 *   rates; and for both shops an encrypted grievance phone. A shop an older run
 *   left behind is brought up to date the same way, and what a developer
 *   changed is left alone;
 * - for each active staff account without TOTP, a placeholder enrolment that
 *   decrypts under no key, in place of M1's enrolment, so the
 *   development-only sign-in can open the admin pages (docs/07 §3.13). It
 *   creates no staff account: `platform:create-admin` does (docs/09 §9.1).
 *
 * One random password per run, for every demo account, goes to the
 * git-ignored tmp/dev_credentials.json with mode 0600 and is never printed.
 * A second run creates no row unless a shop needs a repair: it finds the users
 * by address and the shops by slug, and gives the demo accounts the new password
 * with a new security stamp, as a password change does (docs/07 §3.3), so the
 * file stays true (T-ARCH-036). Later pull requests add what their pages show.
 */

const demoEmail = (local: string) => `${local}@${DEMO_EMAIL_DOMAIN}`

export const DEMO_ACCOUNTS = [
  { key: 'owner', email: demoEmail('owner'), fullName: 'Demo Owner' },
  { key: 'manager', email: demoEmail('manager'), fullName: 'Demo Manager' },
  { key: 'fulfiller', email: demoEmail('fulfiller'), fullName: 'Demo Fulfiller' },
  { key: 'approver', email: demoEmail('approver'), fullName: 'Demo Approver' },
] as const

type AccountKey = (typeof DEMO_ACCOUNTS)[number]['key']

export const DEMO_SHOPS = [
  {
    slug: 'demo-pasal',
    name: 'Demo Pasal',
    active: true,
    members: [
      { account: 'manager', role: 'manager' },
      { account: 'fulfiller', role: 'order_fulfiller' },
    ],
  },
  { slug: 'demo-pasal-2', name: 'Demo Pasal 2', active: false, members: [] },
] as const

// The shop factory's placeholder ciphertext, which decrypts under no key (database/factories).
const PLACEHOLDER_PREFIX = 'v1.factory.'

// The demo shop's delivery (paisa): the valley zone, and every other zone.
const VALLEY_RATE = { feeMinor: 10_000, estMinDays: 1, estMaxDays: 2 }
const ELSEWHERE_RATE = { feeMinor: 20_000, estMinDays: 3, estMaxDays: 5 }

// What each account is, for the credentials file.
const ROLES: Record<AccountKey, string> = {
  owner: 'owner of demo-pasal (active) and demo-pasal-2 (pending_review)',
  manager: 'manager of demo-pasal',
  fulfiller: 'order fulfiller of demo-pasal',
  approver: 'recorded as the approver of demo-pasal; not staff',
}

export default class DemoMarketplaceSeeder extends DevSeeder {
  // One random password per run (docs/09 §8.8).
  protected password = randomBytes(18).toString('base64url')
  protected credentialsPath = app.makePath('tmp', 'dev_credentials.json')

  protected async seed() {
    await this.client.transaction(async (trx) => {
      const users = await this.#accounts(trx)
      await this.#shops(trx, users)
      await this.#staffTotpStandIn(trx)
    })
    await this.#writeCredentials()
  }

  async #accounts(trx: TransactionClientContract) {
    const users = {} as Record<AccountKey, User>
    for (const account of DEMO_ACCOUNTS) {
      const existing = await User.query({ client: trx }).where('email', account.email).first()
      if (existing) {
        // The model's auth hook hashes the new run's password on save.
        existing.passwordHash = this.password
        existing.securityStamp = randomUUID()
        await existing.useTransaction(trx).save()
        users[account.key] = existing
      } else {
        users[account.key] = await UserFactory.client(trx)
          .merge({ email: account.email, fullName: account.fullName, passwordHash: this.password })
          .create()
      }
    }
    return users
  }

  async #shops(trx: TransactionClientContract, users: Record<AccountKey, User>) {
    for (const demo of DEMO_SHOPS) {
      const existing = await Shop.query({ client: trx }).where('slug', demo.slug).first()
      if (existing) {
        await this.#bringUpToDate(trx, existing, demo)
        continue
      }
      const builder = ShopFactory.client(trx).merge({
        slug: demo.slug,
        name: demo.name,
        contactEmail: demoEmail(demo.slug),
        ownerUserId: users.owner.id,
        // The factory's `active` state records this user as the approver.
        approvedBy: demo.active ? users.approver.id : null,
      })
      const shop = await (demo.active ? builder.apply('active') : builder).create()
      for (const member of demo.members) {
        await trx.insertQuery().table('shop_memberships').insert({
          shop_id: shop.id,
          user_id: users[member.account].id,
          role: member.role,
          status: 'active',
          invited_by: users.owner.id,
        })
      }
      await this.#bringUpToDate(trx, shop, demo)
    }
  }

  /*
   * What a demo shop needs, for a shop just created and for one an older run left
   * behind, which `#shops` used to skip. Each step acts only when the state is
   * wrong, so a second run writes nothing and a developer's own change stays:
   * - a placeholder grievance phone (`v1.factory.…`, which decrypts under no key
   *   and made the seller settings page answer 500) is encrypted, as the shop
   *   factory now does;
   * - for the active shop: `post` review mode, else a draft can only be
   *   submitted for a review R1-S does not build; an accepted agreement of the
   *   current version, else `publishProduct` answers 422 `agreement` (the
   *   factory's old version is no longer accepted); and delivery, while it holds
   *   no coverage and no rates, else a product cannot be published or ordered.
   */
  async #bringUpToDate(
    trx: TransactionClientContract,
    shop: Shop,
    demo: (typeof DEMO_SHOPS)[number]
  ) {
    // The shop row is locked first, as every writer of a shop's rows does (docs/05 §4.4 level 0).
    const locked = await trx.rawQuery(
      `SELECT product_review_mode, grievance_contact_phone_enc
         FROM shops WHERE id = ? FOR NO KEY UPDATE`,
      [shop.id]
    )
    const row: { product_review_mode: string; grievance_contact_phone_enc: string | null } =
      locked.rows[0]
    if (String(row.grievance_contact_phone_enc).startsWith(PLACEHOLDER_PREFIX)) {
      const digits = randomInt(0, 100_000_000).toString().padStart(8, '0')
      await trx
        .from('shops')
        .where('id', shop.id)
        .update({
          grievance_contact_phone_enc: encryptField(
            `+97798${digits}`,
            'shops.grievance_contact_phone_enc'
          ),
        })
    }
    if (!demo.active) return

    if (row.product_review_mode !== 'post') {
      await trx.from('shops').where('id', shop.id).update({ product_review_mode: 'post' })
    }
    if (!(await holdsAcceptedAgreement(shop.id, { client: trx }))) {
      await trx
        .insertQuery()
        .table('shop_agreements')
        .insert({
          shop_id: shop.id,
          agreement_version: FACTORY_AGREEMENT_VERSION,
          accepted_by_user_id: shop.ownerUserId,
          ip_hash: randomBytes(32),
          request_id: randomUUID(),
        })
    }
    await this.#delivery(trx, shop.id)
  }

  // Every district the platform offers, with the rate of its zone, while the shop holds neither.
  async #delivery(trx: TransactionClientContract, shopId: string) {
    const saved = await shopShipping(shopId, { client: trx })
    if (saved.coverage.length > 0 || saved.rates.length > 0) return
    const districts = await trx.from('districts').where('is_active', true).select('code')
    const offered = await offeredDistrictZones(
      districts.map((district) => district.code as string),
      { client: trx }
    )
    if (offered.size === 0) {
      throw new Error(
        'No delivery zone is seeded for the demo shop: run the reference seeders first.'
      )
    }
    await replaceShippingRows(trx, shopId, {
      coverage: [...offered.keys()],
      rates: [...new Set(offered.values())].map((zoneCode) => ({
        zoneCode,
        ...(zoneCode === 'ktm_valley' ? VALLEY_RATE : ELSEWHERE_RATE),
      })),
    })
  }

  // In place of M1's TOTP enrolment (docs/07 §3.13); never for a revoked or inactive account.
  async #staffTotpStandIn(trx: TransactionClientContract) {
    const rows = await trx
      .from('users')
      .where('status', 'active')
      .whereNull('mfa_enabled_at')
      .whereExists((query) => {
        query
          .from('platform_staff')
          .whereColumn('platform_staff.user_id', 'users.id')
          .whereNull('platform_staff.revoked_at')
      })
      .select('id')
    for (const row of rows) {
      await trx
        .from('users')
        .where('id', row.id)
        .update({ mfa_enabled_at: trx.raw('now()'), mfa_totp_secret_enc: placeholderCiphertext() })
    }
  }

  async #writeCredentials() {
    const file = {
      note: 'Development only (docs/09 §8.8). Sign in at /dev/sign-in; use this password for password re-entry.',
      password: this.password,
      accounts: DEMO_ACCOUNTS.map((account) => ({
        email: account.email,
        role: ROLES[account.key],
      })),
    }
    await mkdir(dirname(this.credentialsPath), { recursive: true })
    // Narrowed before the password is written: writeFile sets the mode only
    // when it creates the file, and an older file may be wider.
    await writeFile(this.credentialsPath, '', { mode: 0o600 })
    await chmod(this.credentialsPath, 0o600)
    await writeFile(this.credentialsPath, `${JSON.stringify(file, null, 2)}\n`)
  }
}
