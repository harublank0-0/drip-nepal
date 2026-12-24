import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import type { Browser } from '#tests/support/browser'
import { send, signIn } from '#tests/support/courier_http'
import { forgetKeys } from '#tests/support/identity'
import { queued, useJobBoss } from '#tests/support/jobs'
import { addMember, createOwnerShop, type OwnerShop } from '#tests/support/shops'

/*
 * T-SHOP-028: what a store looks like, set by its owner through `updateShopProfile` (docs/06 §13.5;
 * 01 AC-FR-SHOP-003-1, AC-FR-SHOP-003-5, FR-MED-003; store part S4a).
 *
 * - The owner changes the name: trimmed and NFC, 2 to 60 characters, never null; the web address
 *   stays, and the shop's listings are refreshed by a job sent with the change, only when the name
 *   really changed. A manager gets 403 and nothing is written.
 * - The logo and the cover are `ready` uploads of their own kind and of this shop. Another shop's,
 *   another kind's and an unknown ID are the same 404; one still being checked or refused is 422
 *   `not_ready`; null takes the picture away. A manager may change them.
 * - `getSellerShop` answers each with its upload and its public derivatives, and the store's public
 *   page shows them.
 */
const made: string[] = []

const shopPath = (slug: string) => `/api/v1/seller/shops/${slug}`
const shopRow = (id: string) => db.from('shops').where('id', id).firstOrFail()
const patch = (browser: Browser, slug: string, body: unknown, version = 1) =>
  send(browser, 'PATCH', shopPath(slug), body, { 'If-Match': `"${version}"` })
const problems = (body: { errors?: { field: string; code: string }[] }) =>
  (body.errors ?? []).map((item) => [item.field, item.code])

async function shopFor(actor = 'owner') {
  const shop = await createOwnerShop()
  const userId = actor === 'owner' ? shop.ownerId : await addMember(shop.shopId, actor)
  made.push(userId)
  return { shop, browser: await signIn(userId) }
}

const keysOf = (name: string) => ({ '320': `p/${name}/320.webp`, '640': `p/${name}/640.webp` })

async function upload(shop: OwnerShop, kind: string, status = 'ready') {
  const [row] = await db
    .table('media_assets')
    .insert({
      shop_id: shop.shopId,
      kind,
      status,
      mime: 'image/png',
      bytes: 100,
      original_key: `originals/${shop.shopId}/${kind}`,
      upload_etag: '"etag"',
      upload_bytes: 100,
      uploaded_by: shop.ownerId,
      ...(status === 'ready'
        ? {
            derived_keys: JSON.stringify(keysOf(kind)),
            width: 1200,
            height: 400,
            sha256: Buffer.alloc(32, 1),
            processed_at: new Date(),
          }
        : {}),
      ...(status === 'rejected' ? { rejection_reason: 'Refused.' } : {}),
    })
    .returning('id')
  return row.id as string
}

async function refreshesOf(shopId: string) {
  const jobs = await queued<{ shop_id: string }>('catalog.refresh_shop_listings')
  return jobs.filter((job) => job.data.shop_id === shopId)
}

test.group('T-SHOP-028 the name, the logo and the cover of a store', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.teardown(async () => {
    for (const id of made.splice(0)) await forgetKeys('shop_profile_update', id)
  })

  test('T-SHOP-028 the owner renames the store: its address stays and its listings are refreshed [AC-FR-SHOP-003-5]', async ({
    assert,
  }) => {
    const { shop, browser } = await shopFor()
    const answer = await patch(browser, shop.slug, { name: '  Himali Cafe\u0301 Wear ' })
    assert.equal(answer.status, 200, answer.text)
    assert.equal(answer.body.data.name, 'Himali Caf\u00e9 Wear')
    assert.equal(answer.body.data.slug, shop.slug)
    assert.equal(answer.headers.get('etag'), '"2"')
    const row = await shopRow(shop.shopId)
    assert.deepEqual([row.name, row.slug], ['Himali Caf\u00e9 Wear', shop.slug])
    assert.lengthOf(await refreshesOf(shop.shopId), 1)
    const audit = await db
      .from('audit_logs')
      .where({ action: 'shop.profile_update', shop_id: shop.shopId })
      .firstOrFail()
    assert.deepEqual(audit.changes, {
      changed: ['name'],
      name: { from: shop.name, to: 'Himali Caf\u00e9 Wear' },
    })

    // The same name again, and another member alone, leave the listings as they are.
    const same = await patch(browser, shop.slug, { name: row.name }, 2)
    assert.equal(same.body.data.version, 2)
    const described = await patch(browser, shop.slug, { description: 'New pieces weekly.' }, 2)
    assert.equal(described.body.data.version, 3)
    assert.lengthOf(await refreshesOf(shop.shopId), 1)
  })

  test('T-SHOP-028 a name of {label} is 422 {code} and writes nothing [AC-FR-SHOP-003-5]')
    .with([
      { label: 'one letter', value: 'A', code: 'min_length' },
      { label: '61 letters', value: 'a'.repeat(61), code: 'max_length' },
      { label: 'spaces', value: '    ', code: 'required' },
      { label: 'zero-width spaces', value: '\u200B\u200B\u200B', code: 'invalid_character' },
      { label: 'a direction override', value: 'Himali\u202E raeW', code: 'invalid_character' },
      { label: 'a line break', value: 'Himali\nWear', code: 'invalid_character' },
      { label: 'marks alone', value: '***', code: 'invalid_character' },
      { label: 'null', value: null, code: 'required' },
    ])
    .run(async ({ assert }, { value, code }) => {
      const { shop, browser } = await shopFor()
      const before = await shopRow(shop.shopId)
      const answer = await patch(browser, shop.slug, { name: value })
      assert.equal(answer.status, 422, answer.text)
      assert.deepEqual(problems(answer.body), [['name', code]])
      assert.deepEqual(await shopRow(shop.shopId), before)
      assert.lengthOf(await refreshesOf(shop.shopId), 0)
    })

  test('T-SHOP-028 a manager changes the pictures but not the name [AC-FR-SHOP-003-1, AC-FR-SHOP-003-5]', async ({
    assert,
  }) => {
    const { shop, browser } = await shopFor('manager')
    const logo = await upload(shop, 'shop_logo')
    const named = await patch(browser, shop.slug, { name: 'Not Mine', logo_media_id: logo })
    assert.equal(named.status, 403, named.text)
    assert.equal(named.body.code, 'FORBIDDEN')
    const kept = await shopRow(shop.shopId)
    assert.isNull(kept.logo_media_id)
    const pictured = await patch(browser, shop.slug, { logo_media_id: logo })
    assert.equal(pictured.status, 200, pictured.text)
    const changed = await shopRow(shop.shopId)
    assert.equal(changed.logo_media_id, logo)
  })

  test('T-SHOP-028 the logo and the cover are shown to the members and on the store page, and null takes one away [AC-FR-MED-003-1]', async ({
    assert,
  }) => {
    const { shop, browser } = await shopFor()
    const logo = await upload(shop, 'shop_logo')
    const banner = await upload(shop, 'shop_banner')
    const body = { logo_media_id: logo, banner_media_id: banner }
    const saved = await patch(browser, shop.slug, body)
    assert.equal(saved.status, 200, saved.text)
    const pictures = {
      logo: { media_asset_id: logo, srcset_keys: keysOf('shop_logo') },
      banner: { media_asset_id: banner, srcset_keys: keysOf('shop_banner') },
    }
    assert.containSubset(saved.body.data, pictures)
    const read = await send(browser, 'GET', shopPath(shop.slug))
    assert.containSubset(read.body.data, pictures)

    await db
      .from('shops')
      .where('id', shop.shopId)
      .update({ storefront_published_at: new Date(), marketplace_listed: false })
    const store = await send(browser, 'GET', `/api/v1/shops/${shop.slug}`)
    assert.deepEqual(store.body.data.logo, { srcset_keys: keysOf('shop_logo') })
    assert.deepEqual(store.body.data.banner, { srcset_keys: keysOf('shop_banner') })

    const removed = await patch(browser, shop.slug, { logo_media_id: null }, 2)
    assert.isNull(removed.body.data.logo)
    assert.equal(removed.body.data.banner.media_asset_id, banner)
    assert.isEmpty(await refreshesOf(shop.shopId), 'a picture is not copied to the listings')
  })

  test(
    'T-SHOP-028 {member}: an upload that is not this shop’s own of that kind is 404, one not ready is 422 [T-SEC-001]'
  )
    .with([
      { member: 'logo_media_id', kind: 'shop_logo', other: 'shop_banner' },
      { member: 'banner_media_id', kind: 'shop_banner', other: 'shop_logo' },
    ])
    .run(async ({ assert }, { member, kind, other }) => {
      const { shop, browser } = await shopFor()
      const stranger = await createOwnerShop()
      const before = await shopRow(shop.shopId)
      const missing = [
        await upload(stranger, kind),
        await upload(shop, other),
        await upload(shop, 'product_image'),
        '01929c10-0000-7000-8000-0000000000a3',
      ]
      for (const id of missing) {
        const answer = await patch(browser, shop.slug, { [member]: id, description: 'No.' })
        assert.equal(answer.status, 404, answer.text)
        assert.equal(answer.body.code, 'NOT_FOUND')
      }
      for (const status of ['processing', 'rejected']) {
        const id = await upload(shop, kind, status)
        const answer = await patch(browser, shop.slug, { [member]: id, description: 'No.' })
        assert.equal(answer.status, 422, answer.text)
        assert.deepEqual(problems(answer.body), [[member, 'not_ready']])
      }
      const malformed = await patch(browser, shop.slug, { [member]: 'x' })
      assert.deepEqual(problems(malformed.body), [[member, 'uuid']])
      assert.deepEqual(await shopRow(shop.shopId), before)
    })
})
