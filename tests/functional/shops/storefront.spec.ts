import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { DomainError } from '#exceptions/domain_error'
import { clientNetwork, rateLimiter, rateLimitKey } from '#modules/platform/rate_limits'
import { updateStorefront } from '#modules/shops/actions/update_storefront'
import { sellerShopJson } from '#transformers/seller/shop_transformer'
import { testBrowser, type Browser } from '#tests/support/browser'
import { insertLocation, insertPickupAddress } from '#tests/support/schema_rows'
import { configureShipping, readyAsset } from '#tests/support/storefront_products'
import { send, signIn } from '#tests/support/courier_http'
import { forgetKeys, getJson, randomIPv4, type Guest } from '#tests/support/identity'
import { queued, useJobBoss } from '#tests/support/jobs'
import {
  addMember,
  createOwnerShop,
  GRIEVANCE,
  setShopStatus,
  setStorefront,
} from '#tests/support/shops'

/*
 * A shop's own storefront (01 FR-SHOP-016, FR-SRCH-003; docs/06 §13.2, §13.8).
 *
 * - T-SHOP-024 `updateStorefront` ⟳: a new shop is a draft outside the marketplace;
 *   the owner publishes it, takes it back, and turns "Show in marketplace" on and off,
 *   each on its own; publishing needs delivery to be set up; a request that changes
 *   nothing writes nothing; one audit row and one sitemap job for each change.
 * - T-SHOP-025 `getPublicShop`: exactly the closed schema for an open store, listed or
 *   not; a retired slug answers with the current one; a draft, a shop that is not
 *   active and an unknown slug are one 404.
 * - T-API-004, T-SEC-003, T-SEC-001, T-SEC-030, T-SEC-031 on `updateStorefront`: the
 *   version, the members, another owner, the roles and the status gate.
 */
const path = (slug: string) => `/api/v1/seller/shops/${slug}/storefront`
const shopRow = (shopId: string) => db.from('shops').where('id', shopId).firstOrFail()
const audits = (shopId: string) =>
  db.from('audit_logs').where({ action: 'shop.storefront_update', shop_id: shopId }).orderBy('id')
async function sitemapJobs() {
  const jobs = await queued('catalog.generate_sitemap')
  return jobs.length
}
// What the row says now: whether the store is published, and whether the marketplace lists it.
async function stateOf(shopId: string) {
  const row = await shopRow(shopId)
  return { published: row.storefront_published_at !== null, listed: row.marketplace_listed }
}
const DRAFT = { published: false, listed: false }

const patch = (browser: Browser, slug: string, body: unknown, ifMatch: string | null = '"1"') =>
  send(browser, 'PATCH', path(slug), body, ifMatch === null ? {} : { 'If-Match': ifMatch })

// A draft shop, as `platform:create-shop` leaves it, that can deliver unless `shipping` is false.
async function draftShop(options: { shipping?: boolean } = {}) {
  const shop = await createOwnerShop({}, { storefront: 'draft' })
  const owner = await signIn(shop.ownerId)
  if (options.shipping !== false) await configureShipping({ shop, owner })
  const { version } = await shopRow(shop.shopId)
  return { shop, owner, version: version as number, etag: `"${version}"` }
}

const networks: string[] = []
function visitor(): Guest {
  const ip = randomIPv4()
  networks.push(clientNetwork(ip))
  return { browser: testBrowser(), ip }
}
const publicShop = (slug: string) => getJson(visitor(), `/api/v1/shops/${slug}`)

test.group('T-SHOP-024 updateStorefront', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })

  test('T-SHOP-024 a new shop is a draft outside the marketplace; the owner publishes it [AC-FR-SHOP-016-1]', async ({
    assert,
  }) => {
    const { shop, owner, version, etag } = await draftShop()
    const before = await send(owner, 'GET', `/api/v1/seller/shops/${shop.slug}`)
    assert.deepEqual(before.body.data.storefront, { published_at: null, marketplace_listed: false })

    const jobs = await sitemapJobs()
    const response = await patch(owner, shop.slug, { published: true }, etag)
    assert.equal(response.status, 200, response.text)
    assert.equal(response.headers.get('etag'), `"${version + 1}"`)
    const { storefront } = response.body.data
    assert.match(storefront.published_at, /^\d{4}-\d{2}-\d{2}T.*Z$/)
    assert.isFalse(storefront.marketplace_listed)
    const read = await send(owner, 'GET', `/api/v1/seller/shops/${shop.slug}`)
    assert.deepEqual(read.body.data, response.body.data)

    const [audit, ...others] = await audits(shop.shopId)
    assert.lengthOf(others, 0)
    assert.deepEqual(audit.changes, { published: { from: false, to: true } })
    assert.equal(audit.actor_user_id, shop.ownerId)
    assert.equal(audit.actor_role, `shop:${shop.shopId}:owner`)
    assert.equal(await sitemapJobs(), jobs + 1)
  })

  test('T-SHOP-024 the marketplace switch and publication move apart [AC-FR-SHOP-016-3]', async ({
    assert,
  }) => {
    const { shop, owner, version } = await draftShop()
    const state = async (body: object, step: number) => {
      const response = await patch(owner, shop.slug, body, `"${version + step}"`)
      assert.equal(response.status, 200, response.text)
      const { published_at: publishedAt, marketplace_listed: listed } =
        response.body.data.storefront
      return { published: publishedAt !== null, listed, publishedAt }
    }
    const chosen = await state({ marketplace_listed: true }, 0)
    assert.deepInclude(chosen, { published: false, listed: true })
    const live = await state({ published: true }, 1)
    assert.deepInclude(live, { published: true, listed: true })
    const hidden = await state({ marketplace_listed: false }, 2)
    assert.deepEqual(hidden, { published: true, listed: false, publishedAt: live.publishedAt })
    const draft = await state({ published: false }, 3)
    assert.deepInclude(draft, { published: false, listed: false })
    const both = await state({ published: true, marketplace_listed: true }, 4)
    assert.deepInclude(both, { published: true, listed: true })
    const rows = await audits(shop.shopId)
    assert.deepEqual(rows.at(-1)!.changes, {
      published: { from: false, to: true },
      marketplace_listed: { from: false, to: true },
    })
  })

  test('T-SHOP-024 a request that changes nothing writes nothing and keeps the version', async ({
    assert,
  }) => {
    const { shop, owner, version, etag } = await draftShop()
    await patch(owner, shop.slug, { published: true }, etag)
    const before = await shopRow(shop.shopId)
    const jobs = await sitemapJobs()
    for (const body of [{}, { published: true }, { published: true, marketplace_listed: false }]) {
      const response = await patch(owner, shop.slug, body, `"${version + 1}"`)
      assert.equal(response.status, 200, response.text)
      assert.equal(response.headers.get('etag'), `"${version + 1}"`)
    }
    assert.deepEqual(await shopRow(shop.shopId), before)
    assert.lengthOf(await audits(shop.shopId), 1)
    assert.equal(await sitemapJobs(), jobs)
  })

  test('T-SHOP-024 publishing needs delivery to be set up; the switch does not [AC-FR-SHOP-016-2]', async ({
    assert,
  }) => {
    const { shop, owner, version, etag } = await draftShop({ shipping: false })
    const refused = await patch(
      owner,
      shop.slug,
      { published: true, marketplace_listed: true },
      etag
    )
    assert.equal(refused.status, 422, refused.text)
    assert.equal(refused.body.code, 'VALIDATION_FAILED')
    assert.deepEqual(
      refused.body.errors.map((item: { field: string; code: string }) => [item.field, item.code]),
      [['shipping', 'required']]
    )
    const row = await shopRow(shop.shopId)
    assert.isNull(row.storefront_published_at)
    assert.isFalse(row.marketplace_listed)
    assert.equal(row.version, version)
    assert.lengthOf(await audits(shop.shopId), 0)
    const listed = await patch(owner, shop.slug, { marketplace_listed: true }, etag)
    assert.equal(listed.status, 200, listed.text)
  })

  test('T-API-004 no If-Match is 428 and a stale one 412 with the current shop', async ({
    assert,
  }) => {
    const { shop, owner, version } = await draftShop()
    for (const tag of [null, '*', '"1", "2"']) {
      const response = await patch(owner, shop.slug, { published: true }, tag)
      assert.equal(response.status, 428, String(tag))
    }
    const stale = await patch(owner, shop.slug, { published: true }, `"${version + 7}"`)
    assert.equal(stale.status, 412, stale.text)
    assert.equal(stale.body.code, 'VERSION_CONFLICT')
    const read = await send(owner, 'GET', `/api/v1/seller/shops/${shop.slug}`)
    assert.deepEqual(stale.body.current, read.body.data)
    assert.deepEqual(await stateOf(shop.shopId), DRAFT)
  })

  test('T-SEC-003 other members, null and a value that is not a boolean answer 422', async ({
    assert,
  }) => {
    const { shop, owner, etag } = await draftShop()
    const cases: [Record<string, unknown>, string, string][] = [
      [
        { storefront_published_at: '2026-01-01T00:00:00Z' },
        'storefront_published_at',
        'unknown_field',
      ],
      [{ shop_id: shop.shopId }, 'shop_id', 'unknown_field'],
      [{ status: 'active' }, 'status', 'unknown_field'],
      [{ published: null }, 'published', 'required'],
      [{ marketplace_listed: '' }, 'marketplace_listed', 'required'],
      [{ published: 'true' }, 'published', 'boolean'],
      [{ marketplace_listed: 1 }, 'marketplace_listed', 'boolean'],
    ]
    for (const [body, field, code] of cases) {
      const response = await patch(owner, shop.slug, body, etag)
      assert.equal(response.status, 422, JSON.stringify(body))
      assert.deepInclude(response.body.errors[0], { field, code }, JSON.stringify(body))
    }
    assert.deepEqual(await stateOf(shop.shopId), DRAFT)
  })

  test('T-SEC-001 an unrelated owner gets the 404 of an unknown shop, and nothing changes [AC-FR-SHOP-016-5]', async ({
    assert,
  }) => {
    const { shop, version } = await draftShop()
    const other = await draftShop()
    for (const body of [{ published: true }, { marketplace_listed: true }]) {
      const response = await patch(other.owner, shop.slug, body, `"${version}"`)
      assert.equal(response.status, 404, response.text)
      const unknown = await patch(other.owner, 'no-such-shop-here', body, `"${version}"`)
      assert.equal(unknown.status, 404)
      assert.equal(response.body.code, unknown.body.code)
      assert.equal(response.body.detail, unknown.body.detail)
    }
    const signedOut = await patch(testBrowser(), shop.slug, { published: true }, `"${version}"`)
    assert.oneOf(signedOut.status, [401, 403])
    assert.deepEqual(await stateOf(shop.shopId), DRAFT)
  })

  test('T-SEC-030 a manager may change it; the other roles get 403 [AC-FR-SHOP-016-5]', async ({
    assert,
  }) => {
    const { shop, etag } = await draftShop()
    for (const role of ['catalog_editor', 'order_fulfiller', 'viewer']) {
      const member = await signIn(await addMember(shop.shopId, role))
      const response = await patch(member, shop.slug, { published: true }, etag)
      assert.equal(response.status, 403, role)
      assert.equal(response.body.code, 'FORBIDDEN', role)
    }
    const manager = await signIn(await addMember(shop.shopId, 'manager'))
    const response = await patch(manager, shop.slug, { published: true }, etag)
    assert.equal(response.status, 200, response.text)
  })

  test('T-SEC-031 only an active shop may change it, also when the status moves in between', async ({
    assert,
  }) => {
    for (const status of ['pending_review', 'suspended', 'rejected', 'closed'] as const) {
      const { shop, owner, etag } = await draftShop()
      await setShopStatus(shop.shopId, status)
      const response = await patch(owner, shop.slug, { marketplace_listed: true }, etag)
      assert.equal(response.status, 403, status)
      assert.equal(response.body.code, 'SHOP_NOT_ACTIVE', status)
      assert.deepEqual(await stateOf(shop.shopId), DRAFT)
    }
    // `seller_context` read the shop active; the suspension committed before the action's lock.
    const { shop, version } = await draftShop()
    await setShopStatus(shop.shopId, 'suspended')
    const error = await updateStorefront(
      {
        shop: {
          id: shop.shopId,
          slug: shop.slug,
          name: shop.name,
          status: 'active',
          suspensionMode: null,
          actor: 'owner',
          storeOpen: false,
          viaRedirect: false,
        },
        expectedVersion: version,
        changes: { published: true },
      },
      {
        actor: { type: 'shop_member', userId: shop.ownerId, role: 'shop:x:owner', requestId: null },
        present: (row) => sellerShopJson(row, 'owner'),
      }
    ).then(
      () => null,
      (e: unknown) => e
    )
    assert.instanceOf(error, DomainError)
    assert.equal((error as DomainError).code, 'SHOP_NOT_ACTIVE')
    assert.deepEqual(await stateOf(shop.shopId), DRAFT)
  })
})

test.group('T-SHOP-025 getPublicShop', (group) => {
  group.each.teardown(async () => {
    for (const network of networks.splice(0)) await forgetKeys('catalog_ip', network)
  })

  test('T-SHOP-025 an open store answers exactly its public members, listed or not [AC-FR-SRCH-003-1, AC-FR-SHOP-003-3]', async ({
    assert,
  }) => {
    const { shop } = await draftShop()
    await db
      .from('shops')
      .where('id', shop.shopId)
      .update({ description: 'Handmade dhaka.', instagram_handle: 'thulopasal' })
    await setStorefront(shop.shopId, { published: true, listed: false })
    const response = await publicShop(shop.slug)
    assert.equal(response.status, 200, response.text)
    const { delivery, ...rest } = response.body.data
    assert.deepEqual(rest, {
      slug: shop.slug,
      name: shop.name,
      description: 'Handmade dhaka.',
      logo: null,
      banner: null,
      district: null,
      return_policy: 'Returns within 7 days, unworn and with tags.',
      contact: { email: shop.contactEmail, phone: '+97714123456' },
      social: { whatsapp: null, instagram: 'thulopasal', tiktok: null, facebook: null },
    })
    assert.isAbove(delivery.length, 0)
    for (const offer of delivery) {
      assert.sameMembers(Object.keys(offer), [
        'zone_code',
        'zone_name',
        'fee',
        'est_min_days',
        'est_max_days',
      ])
      assert.equal(offer.fee.currency, 'NPR')
      assert.isTrue(Number.isInteger(offer.fee.amount_minor))
    }
    for (const secret of [
      shop.shopId,
      shop.ownerId,
      GRIEVANCE.name,
      GRIEVANCE.phone,
      '123456789',
    ]) {
      assert.notInclude(response.text, secret)
    }
    await setStorefront(shop.shopId, { published: true, listed: true })
    const listed = await publicShop(shop.slug)
    assert.deepEqual(listed.body.data, response.body.data)
  })

  test('T-SHOP-025 the logo and the cover once they are ready, and the district of the pickup address, never the address', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    await insertLocation()
    const addressId = await insertPickupAddress(shop.shopId)
    await db.from('shop_addresses').where('id', addressId).update({ is_default: true })
    const logo = await readyAsset(shop.shopId, shop.ownerId, 320)
    const banner = await readyAsset(shop.shopId, shop.ownerId, 1280)
    await db.from('media_assets').where('id', logo).update({ kind: 'shop_logo' })
    await db.from('media_assets').where('id', banner).update({ kind: 'shop_banner' })
    await db
      .from('shops')
      .where('id', shop.shopId)
      .update({ logo_media_id: logo, banner_media_id: banner })
    const { status, body, text } = await publicShop(shop.slug)
    assert.equal(status, 200, text)
    assert.deepEqual(body.data.logo, {
      srcset_keys: { '320': 'p/x/abcdef0123456789-320.webp' },
    })
    assert.deepEqual(body.data.banner, {
      srcset_keys: { '1280': 'p/x/abcdef0123456789-1280.webp' },
    })
    assert.deepEqual(body.data.district, { code: '306', name: 'Kathmandu' })
    assert.notInclude(text, 'originals/')
    assert.notInclude(text, 'Ram Thapa')

    // An image that is not ready, and an archived address, are none.
    await db
      .from('media_assets')
      .where('id', logo)
      .update({ status: 'rejected', rejection_reason: 'Not an image' })
    await db
      .from('shop_addresses')
      .where('id', addressId)
      .update({ is_default: false, archived_at: db.raw('now()') })
    const later = await publicShop(shop.slug)
    assert.isNull(later.body.data.logo)
    assert.isNull(later.body.data.district)
  })

  test('T-SHOP-025 429 past catalog_ip, for one client network only [T-SEC-036]', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    const caller = visitor()
    const url = `/api/v1/shops/${shop.slug}`
    await rateLimiter('catalog_ip').set(
      rateLimitKey('catalog_ip', clientNetwork(caller.ip)),
      119,
      '1 minute'
    )
    const last = await getJson(caller, url)
    assert.equal(last.status, 200, last.text)
    const limited = await getJson(caller, url)
    assert.equal(limited.status, 429, limited.text)
    assert.equal(limited.body.code, 'RATE_LIMITED')
    const other = await publicShop(shop.slug)
    assert.equal(other.status, 200, other.text)
  })

  test('T-SHOP-025 a retired slug answers with the current one [AC-FR-SHOP-012-2]', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    const old = `old-${shop.slug}`.slice(0, 40)
    await db.table('slug_redirects').insert({
      entity_type: 'shop',
      old_slug: old,
      entity_id: shop.shopId,
    })
    const response = await publicShop(old)
    assert.equal(response.status, 200, response.text)
    assert.equal(response.body.data.slug, shop.slug)
    // Of a draft it says nothing, the current slug included.
    await setStorefront(shop.shopId, { published: false, listed: true })
    const draft = await publicShop(old)
    assert.equal(draft.status, 404)
    assert.notInclude(draft.text, shop.slug)
  })

  test('T-SHOP-025 a draft, a shop that is not active and an unknown slug are one 404 [AC-FR-SRCH-003-2]', async ({
    assert,
  }) => {
    const unknown = await publicShop('no-such-shop-here')
    assert.equal(unknown.status, 404)
    const draft = await createOwnerShop({}, { storefront: 'draft' })
    await setStorefront(draft.shopId, { published: false, listed: true })
    const slugs = [draft.slug, 'NOT_A_SLUG']
    for (const status of ['pending_review', 'rejected', 'suspended', 'closed'] as const) {
      const shop = await createOwnerShop()
      await setShopStatus(shop.shopId, status)
      slugs.push(shop.slug)
    }
    for (const slug of slugs) {
      const response = await publicShop(slug)
      assert.equal(response.status, 404, slug)
      assert.equal(response.body.code, unknown.body.code, slug)
      assert.equal(response.body.detail, unknown.body.detail, slug)
    }
  })
})
