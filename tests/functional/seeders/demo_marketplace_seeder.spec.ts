import { randomBytes } from 'node:crypto'
import { readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import hash from '@adonisjs/core/services/hash'
import type { QueryClientContract } from '@adonisjs/lucid/types/database'
import DemoMarketplaceSeeder, {
  DEMO_ACCOUNTS,
  DEMO_SHOPS,
} from '#database/seeders/dev/01_demo_marketplace_seeder'
import { UserFactory } from '#database/factories/user_factory'
import { FACTORY_AGREEMENT_VERSION, ShopFactory } from '#database/factories/shop_factory'
import { placeholderCiphertext } from '#database/factories/placeholder_ciphertext'
import { DEMO_EMAIL_DOMAIN } from '#modules/identity/queries'
import { replaceShippingRows } from '#modules/logistics/actions/shop_shipping'
import { offeredDistrictZones } from '#modules/logistics/queries'
import { decryptField } from '#modules/platform/crypto/field_decrypter'
import { encryptField } from '#modules/platform/crypto/field_encrypter'
import { holdsAcceptedAgreement } from '#modules/shops/queries'
import { staffUser } from '#tests/support/courier_http'

/*
 * T-ARCH-036, the demo marketplace seeder (docs/09 §8.8). Its guards are
 * T-ARCH-019 and T-ARCH-020. Each run writes its credentials file to a
 * temporary path, so a developer's tmp/dev_credentials.json is never
 * touched. The active shop gets what it needs to publish and to take an
 * order (delivery, the current agreement, `post` mode, an encrypted phone),
 * and an older run's shop is brought up to date without overwriting what a
 * developer changed.
 */

class SeederUnderTest extends DemoMarketplaceSeeder {
  constructor(client: QueryClientContract, path: string) {
    super(client)
    this.credentialsPath = path
  }
  get runPassword() {
    return this.password
  }
}

const files: string[] = []
function credentialsPath() {
  const path = join(tmpdir(), `t-arch-036-${randomBytes(6).toString('hex')}.json`)
  files.push(path)
  return path
}

async function seed(path = credentialsPath()) {
  const seeder = new SeederUnderTest(db.connection(), path)
  await seeder.run()
  return { seeder, path }
}

async function credentials(path: string) {
  return JSON.parse(await readFile(path, 'utf8')) as {
    password: string
    accounts: { email: string; role: string }[]
  }
}

const emails = DEMO_ACCOUNTS.map((account) => account.email)

async function counts() {
  const total = async (table: string) => {
    const row = await db.from(table).count('* as total').first()
    return Number(row?.total)
  }
  return {
    users: await total('users'),
    shops: await total('shops'),
    shop_memberships: await total('shop_memberships'),
    shop_agreements: await total('shop_agreements'),
    shop_delivery_coverage: await total('shop_delivery_coverage'),
    shop_shipping_rates: await total('shop_shipping_rates'),
  }
}

const PHONE_AAD = 'shops.grievance_contact_phone_enc'
const demoShop = (slug: string) => db.from('shops').where('slug', slug).firstOrFail()

async function delivery(shopId: string) {
  const coverage = await db.from('shop_delivery_coverage').where('shop_id', shopId)
  const rates = await db
    .from('shop_shipping_rates')
    .where('shop_id', shopId)
    .orderBy('zone_code')
    .select('zone_code', 'fee_minor', 'est_min_days', 'est_max_days')
  return { coverage: coverage.map((row) => row.district_code as string).sort(), rates }
}

// Every district the platform offers, as the seeder covers them.
async function offeredDistricts() {
  const districts = await db.from('districts').where('is_active', true).select('code')
  const offered = await offeredDistrictZones(districts.map((row) => row.code as string))
  return [...offered.keys()].sort()
}

const DEMO_RATES = [
  { zone_code: 'ktm_valley', fee_minor: 10000, est_min_days: 1, est_max_days: 2 },
  { zone_code: 'outside_valley', fee_minor: 20000, est_min_days: 3, est_max_days: 5 },
]

test.group('T-ARCH-036 demo marketplace seeder', (group) => {
  group.teardown(async () => {
    await Promise.all(files.map((path) => rm(path, { force: true })))
  })

  test('T-ARCH-036 creates the demo accounts, shops and members, and no other user', async ({
    assert,
  }) => {
    const before = await counts()
    await seed()

    // Every user the run adds is a demo account, the approver included.
    const after = await counts()
    assert.equal(after.users - before.users, DEMO_ACCOUNTS.length)
    const users = await db.from('users').whereIn('email', emails).orderBy('email')
    assert.lengthOf(users, DEMO_ACCOUNTS.length)
    for (const user of users) assert.isTrue(user.email.endsWith(`@${DEMO_EMAIL_DOMAIN}`))
    for (const user of users) {
      assert.equal(user.status, 'active')
      assert.isNotNull(user.email_verified_at)
    }
    const byEmail = new Map(users.map((user) => [user.email, user.id]))
    const owner = byEmail.get(DEMO_ACCOUNTS[0].email)

    const shops = await db.from('shops').whereIn('slug', ['demo-pasal', 'demo-pasal-2'])
    const shop = (slug: string) => shops.find((row) => row.slug === slug)
    assert.equal(shop('demo-pasal').status, 'active')
    assert.equal(shop('demo-pasal-2').status, 'pending_review')
    assert.equal(shop('demo-pasal').product_review_mode, 'post', 'its drafts publish directly')
    assert.equal(shop('demo-pasal-2').product_review_mode, 'pre')
    for (const row of shops) {
      assert.equal(row.owner_user_id, owner)
      assert.isTrue(row.contact_email.endsWith(`@${DEMO_EMAIL_DOMAIN}`))
    }
    const approver = DEMO_ACCOUNTS.find((account) => account.key === 'approver')!
    assert.equal(shop('demo-pasal').approved_by, byEmail.get(approver.email))
    assert.lengthOf(await db.from('shop_agreements').where('shop_id', shop('demo-pasal').id), 1)

    // The active shop delivers everywhere the platform offers, at the demo rates; the pending one has no delivery.
    const everywhere = await offeredDistricts()
    assert.isAbove(everywhere.length, 70)
    assert.deepEqual(await delivery(shop('demo-pasal').id), {
      coverage: everywhere,
      rates: DEMO_RATES,
    })
    assert.deepEqual(await delivery(shop('demo-pasal-2').id), { coverage: [], rates: [] })
    // Both grievance phones decrypt, as the settings page needs.
    for (const row of shops) {
      assert.match(decryptField(row.grievance_contact_phone_enc, PHONE_AAD), /^\+97798\d{8}$/)
    }

    const members = await db
      .from('shop_memberships')
      .where('shop_id', shop('demo-pasal').id)
      .select('user_id', 'role', 'status')
    assert.sameDeepMembers(
      members,
      DEMO_SHOPS[0].members.map((member) => ({
        user_id: byEmail.get(DEMO_ACCOUNTS.find((a) => a.key === member.account)!.email),
        role: member.role,
        status: 'active',
      }))
    )
  })

  test('T-ARCH-036 writes the password to a 0600 file and never prints it', async ({ assert }) => {
    const printed: string[] = []
    const writes = [process.stdout.write, process.stderr.write]
    const capture = (chunk: unknown) => {
      printed.push(String(chunk))
      return true
    }
    process.stdout.write = capture as typeof process.stdout.write
    process.stderr.write = capture as typeof process.stderr.write
    let run: Awaited<ReturnType<typeof seed>>
    try {
      run = await seed()
    } finally {
      process.stdout.write = writes[0]
      process.stderr.write = writes[1]
    }

    const file = await credentials(run.path)
    assert.equal(file.password, run.seeder.runPassword)
    const { mode } = await stat(run.path)
    assert.equal(mode & 0o777, 0o600)
    assert.sameMembers(
      file.accounts.map((account) => account.email),
      emails
    )
    for (const user of await db.from('users').whereIn('email', emails)) {
      assert.isTrue(await hash.verify(user.password_hash, file.password))
    }
    assert.notInclude(printed.join(''), file.password)
  })

  test('T-ARCH-036 narrows an older, wider credentials file to 0600', async ({ assert }) => {
    const path = credentialsPath()
    await writeFile(path, '{}\n', { mode: 0o644 })
    await seed(path)
    const { mode } = await stat(path)
    assert.equal(mode & 0o777, 0o600)
  })

  test('T-ARCH-036 a second run adds no row and keeps the file true', async ({ assert }) => {
    const first = await seed()
    const before = await counts()
    const stamp = async () => {
      const row = await db.from('users').where('email', DEMO_ACCOUNTS[0].email).first()
      return row.security_stamp as string
    }
    const firstStamp = await stamp()
    const second = await seed()

    assert.deepEqual(await counts(), before)
    assert.notEqual(second.seeder.runPassword, first.seeder.runPassword)
    const file = await credentials(second.path)
    assert.equal(file.password, second.seeder.runPassword)
    const owner = await db.from('users').where('email', DEMO_ACCOUNTS[0].email).first()
    assert.isTrue(await hash.verify(owner.password_hash, second.seeder.runPassword))
    assert.isFalse(await hash.verify(owner.password_hash, first.seeder.runPassword))
    // A new password comes with a new security stamp, as a password change does.
    assert.notEqual(await stamp(), firstStamp)
  })

  test('T-ARCH-036 brings a demo shop that an older run left behind up to date', async ({
    assert,
  }) => {
    // What an older run left: the demo owner and approver, and `demo-pasal` active in `pre` mode, with a
    // placeholder phone, no delivery and only an old agreement version (`shop_agreements` is append-only,
    // so the shop is built this way instead of by taking the current row away).
    const emailOf = (key: string) => DEMO_ACCOUNTS.find((account) => account.key === key)!.email
    const owner = await UserFactory.merge({ email: emailOf('owner') }).create()
    const approver = await UserFactory.merge({ email: emailOf('approver') }).create()
    const stale = await ShopFactory.merge({
      slug: 'demo-pasal',
      name: 'Demo Pasal',
      contactEmail: `demo-pasal@${DEMO_EMAIL_DOMAIN}`,
      ownerUserId: owner.id,
    }).create()
    await db.table('shop_agreements').insert({
      shop_id: stale.id,
      agreement_version: '2026-01-01',
      accepted_by_user_id: owner.id,
      ip_hash: randomBytes(32),
      request_id: 'older-run',
    })
    await db
      .from('shops')
      .where('id', stale.id)
      .update({
        status: 'active',
        approved_at: db.raw('now()'),
        approved_by: approver.id,
        product_review_mode: 'pre',
        grievance_contact_phone_enc: placeholderCiphertext(),
      })
    // The pending shop an older run made holds a placeholder phone too.
    const pending = await ShopFactory.merge({
      slug: 'demo-pasal-2',
      name: 'Demo Pasal 2',
      contactEmail: `demo-pasal-2@${DEMO_EMAIL_DOMAIN}`,
      ownerUserId: owner.id,
    }).create()
    await db
      .from('shops')
      .where('id', pending.id)
      .update({ grievance_contact_phone_enc: placeholderCiphertext() })
    assert.isFalse(await holdsAcceptedAgreement(stale.id))

    await seed()

    const repaired = await demoShop('demo-pasal')
    assert.equal(repaired.id, stale.id, 'the shop is repaired, not replaced')
    assert.equal(repaired.product_review_mode, 'post')
    assert.match(decryptField(repaired.grievance_contact_phone_enc, PHONE_AAD), /^\+97798\d{8}$/)
    assert.isTrue(await holdsAcceptedAgreement(stale.id))
    const versions = await db
      .from('shop_agreements')
      .where('shop_id', stale.id)
      .select('agreement_version')
    assert.sameMembers(
      versions.map((row) => row.agreement_version),
      ['2026-01-01', FACTORY_AGREEMENT_VERSION],
      'the old acceptance stays'
    )
    assert.deepEqual(await delivery(stale.id), {
      coverage: await offeredDistricts(),
      rates: DEMO_RATES,
    })

    // The pending shop's phone is repaired, and only its phone: no `post` mode, agreement or delivery.
    const waiting = await demoShop('demo-pasal-2')
    assert.equal(waiting.id, pending.id)
    assert.equal(waiting.status, 'pending_review')
    assert.match(decryptField(waiting.grievance_contact_phone_enc, PHONE_AAD), /^\+97798\d{8}$/)
    assert.equal(waiting.product_review_mode, 'pre')
    assert.lengthOf(await db.from('shop_agreements').where('shop_id', pending.id), 0)
    assert.deepEqual(await delivery(pending.id), { coverage: [], rates: [] })

    // A further run changes nothing.
    const before = await counts()
    const phone = repaired.grievance_contact_phone_enc
    await seed()
    assert.deepEqual(await counts(), before)
    const again = await demoShop('demo-pasal')
    assert.equal(again.grievance_contact_phone_enc, phone)
  })

  test('T-ARCH-036 leaves what a developer changed alone', async ({ assert }) => {
    await seed()
    const shop = await demoShop('demo-pasal')
    const second = await demoShop('demo-pasal-2')
    // A developer's own delivery (one district, one rate) and a real phone.
    await db.transaction((trx) =>
      replaceShippingRows(trx, shop.id, {
        coverage: ['306'],
        rates: [{ zoneCode: 'ktm_valley', feeMinor: 5000, estMinDays: 1, estMaxDays: 1 }],
      })
    )
    const ownPhone = encryptField('+9779811111111', PHONE_AAD)
    await db.from('shops').where('id', shop.id).update({ grievance_contact_phone_enc: ownPhone })
    assert.lengthOf(await db.from('shop_agreements').where('shop_id', second.id), 0)

    await seed()

    assert.deepEqual(await delivery(shop.id), {
      coverage: ['306'],
      rates: [{ zone_code: 'ktm_valley', fee_minor: 5000, est_min_days: 1, est_max_days: 1 }],
    })
    const kept = await demoShop('demo-pasal')
    assert.equal(kept.grievance_contact_phone_enc, ownPhone)
    // The pending shop is not the active one: no `post` mode, no agreement, no delivery.
    const secondAfter = await demoShop('demo-pasal-2')
    assert.equal(secondAfter.product_review_mode, 'pre')
    assert.equal(secondAfter.grievance_contact_phone_enc, second.grievance_contact_phone_enc)
    assert.lengthOf(await db.from('shop_agreements').where('shop_id', second.id), 0)
    assert.deepEqual(await delivery(second.id), { coverage: [], rates: [] })
  })

  test('T-ARCH-036 gives active staff without TOTP a placeholder enrolment', async ({ assert }) => {
    const staff = async (status?: 'suspended') => {
      const user = await (status ? UserFactory.apply(status) : UserFactory).create()
      await db.table('platform_staff').insert({ user_id: user.id, role: 'support_agent' })
      return user.id
    }
    const waiting = await staff()
    const suspended = await staff('suspended')
    const revoked = await staff()
    const revoker = await UserFactory.create()
    await db
      .from('platform_staff')
      .where('user_id', revoked)
      .update({ revoked_at: db.raw('now()'), revoked_by: revoker.id })
    const enrolled = await staffUser('platform_admin')
    const secret = (id: string) => db.from('users').where('id', id).first()
    const enrolledBefore = await secret(enrolled)

    await seed()

    const after = await secret(waiting)
    assert.isNotNull(after.mfa_enabled_at)
    assert.match(after.mfa_totp_secret_enc, /^v1\.factory\./)
    for (const id of [suspended, revoked]) {
      const row = await secret(id)
      assert.isNull(row.mfa_enabled_at)
      assert.isNull(row.mfa_totp_secret_enc)
    }
    const enrolledAfter = await secret(enrolled)
    assert.equal(enrolledAfter.mfa_totp_secret_enc, enrolledBefore.mfa_totp_secret_enc)
  })
})
