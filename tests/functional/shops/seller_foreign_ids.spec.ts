import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import type { Browser } from '#tests/support/browser'
import { kathmanduDayOf } from '#shared/format/kathmandu'
import { encryptField } from '#modules/platform/crypto/field_encrypter'
import { courierWorld, NCM_TOKEN, OWNER_PASSWORD, type CourierWorld } from '#tests/support/courier'
import { key, signIn } from '#tests/support/courier_http'
import { useJobBoss } from '#tests/support/jobs'
import { sentPhoto } from '#tests/support/chat_photo_views'
import { chatSwitchedOn } from '#tests/support/live'
import { fakeObjectStorage, type MemoryObjectStorage } from '#tests/support/object_storage'
import {
  accountChat,
  conversationPhotoValues,
  insertChatImage,
  insertUser,
} from '#tests/support/schema_rows'
import { requestRoute, sellerRoutes, type WalkedRoute } from '#tests/support/route_walk'

/*
 * T-SEC-001 (b) and (c), generated from the route list (docs/07 §4.9): the owner of shop A, under
 * A's own slug, sends the IDs of shop B.
 * - (b) in the path of every seller route and page that takes one: 404 `NOT_FOUND`, the same
 *   answer as for an ID of nothing. A route whose write needs a body has a whole one in `BODIES`,
 *   so the request reaches the query and is not refused before it; a new route that needs one
 *   answers 422 here and fails.
 * - (c) in the body fields that carry one and that name a record of the shop: the answer of an ID
 *   of nothing, never a success.
 * - A page or a list that takes no ID holds nothing of B: not its shop, nor any record of it.
 * Nothing of B changes, in any table that has a `shop_id`. The retired and the unknown slug, (a),
 * and the removed member, (d), are in seller_route_matrix.spec.ts and seller_context.spec.ts.
 */
const BODIES: Record<string, unknown> = {
  updateProduct: { title: 'Another title' },
  replaceProductVariants: {
    option_axes: [],
    variants: [{ option_value_codes: {}, sku: 'OTHER-1', price_minor: 1000 }],
  },
  replaceProductMedia: { items: [] },
  adjustInventory: { delta: 1, reason_code: 'received_stock' },
  stocktakeInventory: { counted_quantity: 1, expected_on_hand: 5 },
  rejectShopOrder: { scope: 'all', reason: 'out_of_stock' },
  recordFulfillmentEvent: { event: 'packed' },
  recordCodCollection: { outcome: 'collected', amount_minor: 110000 },
  recordCourierCancellation: { outcome: 'cancelled', requested_by: 'vendor' },
  addShopOrderComment: { body: 'Pack with care' },
  createShopChatPhoto: { mime: 'image/jpeg', bytes: 2048 },
  rekeyShopCourierAccount: { credentials: { token: NCM_TOKEN }, password: OWNER_PASSWORD },
  disableShopCourierAccount: { password: OWNER_PASSWORD },
  updatePickupAddress: { is_default: true },
}

type Shop = CourierWorld & { productId: string; ids: Record<string, string> }

// A shop with one of everything a seller route can name.
async function shopWithEverything(storage: MemoryObjectStorage): Promise<Shop> {
  const world = await courierWorld()
  const variant = await db.from('product_variants').where('id', world.variantId).firstOrFail()
  const conversation = await accountChat(world.shopId, await insertUser())
  const photoId = await insertChatImage(world.shopId)
  await db.table('conversation_photos').insert(
    conversationPhotoValues({ id: conversation.id, shopId: world.shopId }, photoId, {
      side: 'shop',
    })
  )
  const sent = await sentPhoto(storage, { id: conversation.id, shopId: world.shopId })
  const [asset] = await db
    .table('media_assets')
    .insert({
      shop_id: world.shopId,
      uploaded_by: world.ownerId,
      kind: 'product_image',
      original_key: `uploads/${world.shopId}/${randomUUID()}`,
      mime: 'image/jpeg',
      bytes: 2048,
    })
    .returning('id')
  return {
    ...world,
    productId: variant.product_id,
    ids: {
      productId: variant.product_id,
      variantId: world.variantId,
      mediaAssetId: asset.id,
      shopOrderNumber: world.shopOrder.number,
      conversationId: conversation.id,
      messageId: conversation.messageId,
      photoId,
      sentPhotoId: sent.id,
      accountId: world.accountId,
      addressId: world.addressId,
    },
  }
}

const nothing = () => ({
  productId: randomUUID(),
  variantId: randomUUID(),
  mediaAssetId: randomUUID(),
  shopOrderNumber: 'DN-ZZZZZZZ-1',
  conversationId: randomUUID(),
  messageId: randomUUID(),
  photoId: randomUUID(),
  sentPhotoId: randomUUID(),
  accountId: randomUUID(),
  addressId: randomUUID(),
})

// A problem without the two members that name the request itself.
const withoutRequest = (problem: Record<string, unknown> | null) =>
  Object.fromEntries(
    Object.entries(problem ?? {}).filter(([member]) => !['request_id', 'instance'].includes(member))
  )

// What an answer says: a page's object without its layout, and neither with the ID of its request
// or the moment it was read.
const content = (text: string) =>
  (
    /<script data-page="app" type="application\/json">([^<]*)<\/script>/.exec(text)?.[1] ?? text
  ).replace(/"(request_id|read_at)":"[^"]*"/g, '')

// Every row of the shop, in every table that has a `shop_id`, as one text for each table.
async function rowsOf(shopId: string) {
  const tables = await db
    .from('information_schema.columns')
    .where({ table_schema: 'public', column_name: 'shop_id' })
    .orderBy('table_name')
    .select('table_name')
  const rows: Record<string, string> = {}
  for (const { table_name: name } of tables) {
    const read = await db.rawQuery(
      `SELECT coalesce(string_agg(t::text, E'\\n' ORDER BY t::text), '') AS rows FROM ?? t WHERE t.shop_id = ?`,
      [name, shopId]
    )
    rows[name] = read.rows[0].rows
  }
  return rows
}

test.group('T-SEC-001 the IDs of another shop', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.timeout(60_000)
  group.each.setup(chatSwitchedOn)
  let storage: MemoryObjectStorage
  group.each.setup(() => {
    const { fake, restore } = fakeObjectStorage()
    storage = fake
    return restore
  })

  function sent(route: WalkedRoute, own: Shop, ids: Record<string, string>) {
    const bodies: Record<string, unknown> = {
      ...BODIES,
      sendShopMessage: { client_message_id: randomUUID(), body: 'Namaste' },
      markShopConversationRead: { last_message_id: ids.messageId },
      bookCourierShipment: {
        account_id: own.accountId,
        pickup_address_id: own.addressId,
        service_code: 'Door2Door',
        origin_branch_id: own.originBranchId,
        destination_branch_id: own.destinationBranchId,
      },
    }
    return {
      body: bodies[route.name],
      headers: { 'Idempotency-Key': key(), 'If-Match': '"1"' },
    }
  }

  async function answer(
    browser: Browser,
    route: WalkedRoute,
    own: Shop,
    ids: Record<string, string>
  ) {
    // Only a photo that was sent opens; the upload's own routes name one that was not.
    const photoId = route.name === 'viewShopChatPhoto' ? ids.sentPhotoId : ids.photoId
    const params = { ...ids, photoId, shopSlug: own.slug, size: 'thumb' }
    const { status, body } = await requestRoute(browser, route, params, sent(route, own, ids))
    return { status, problem: withoutRequest(body) }
  }

  const idRoutes = () => sellerRoutes().filter((route) => /:(?!shopSlug|size)/.test(route.pattern))

  test('T-SEC-001 another shop’s ID in the path is the 404 of an ID of nothing, on every route that takes one', async ({
    assert,
  }) => {
    const own = await shopWithEverything(storage)
    const other = await shopWithEverything(storage)
    const browser = await signIn(own.ownerId)
    const before = await rowsOf(other.shopId)
    const routes = idRoutes()
    // The filter found them; the matrix test holds the whole list.
    assert.isAbove(routes.length, 35)

    const wrong: string[] = []
    for (const route of routes) {
      const foreign = await answer(browser, route, own, other.ids)
      const missing = await answer(browser, route, own, nothing())
      const same = JSON.stringify(foreign) === JSON.stringify(missing)
      const code = route.page ? 'NOT_FOUND' : foreign.problem.code
      if (foreign.status !== 404 || code !== 'NOT_FOUND' || !same) {
        wrong.push(`${route.name}: ${JSON.stringify(foreign)}, missing ${JSON.stringify(missing)}`)
      }
      // The own conversation does not open another one's photo.
      if (!route.pattern.includes(':photoId')) continue
      const mixed = await answer(browser, route, own, {
        ...other.ids,
        conversationId: own.ids.conversationId,
      })
      if (JSON.stringify(mixed) !== JSON.stringify(missing)) {
        wrong.push(`${route.name}, own chat: ${JSON.stringify(mixed)}`)
      }
    }
    assert.equal(wrong.join('\n'), '')
    assert.deepEqual(await rowsOf(other.shopId), before)
  })

  // The control of the test above: a route that is 404 for every ID would pass it.
  test('T-SEC-001 the shop’s own IDs are found on every one of those routes', async ({
    assert,
  }) => {
    const browsers = new Map<string, Browser>()
    const notFound: string[] = []
    let shared: Shop | null = null
    const sharedShop = async () => (shared ??= await shopWithEverything(storage))
    for (const route of idRoutes()) {
      // A shop for each write, since one may remove what the next one names.
      const own = route.method === 'GET' ? await sharedShop() : await shopWithEverything(storage)
      const browser = browsers.get(own.ownerId) ?? (await signIn(own.ownerId))
      browsers.set(own.ownerId, browser)
      const { status } = await answer(browser, route, own, own.ids)
      if (status === 404) notFound.push(route.name)
    }
    assert.deepEqual(notFound, [])
  })

  test('T-SEC-001 another shop’s ID in the body is answered as an ID of nothing', async ({
    assert,
  }) => {
    const own = await shopWithEverything(storage)
    const other = await shopWithEverything(storage)
    const browser = await signIn(own.ownerId)
    const before = await rowsOf(other.shopId)
    const booking = {
      account_id: own.accountId,
      pickup_address_id: own.addressId,
      service_code: 'Door2Door',
      origin_branch_id: own.originBranchId,
      destination_branch_id: own.destinationBranchId,
    }
    const cases: [string, (ids: Record<string, string>) => unknown][] = [
      [
        'replaceProductVariants',
        (ids) => ({
          option_axes: [],
          variants: [
            { id: ids.variantId, option_value_codes: {}, sku: 'OTHER-2', price_minor: 1000 },
          ],
        }),
      ],
      [
        'replaceProductMedia',
        (ids) => ({ items: [{ media_asset_id: ids.mediaAssetId, position: 1, alt_text: null }] }),
      ],
      ['bookCourierShipment', (ids) => ({ ...booking, account_id: ids.accountId })],
      ['bookCourierShipment', (ids) => ({ ...booking, pickup_address_id: ids.addressId })],
      [
        'replaceLogisticsSettings',
        (ids) => ({ fulfillment_mode: 'vendor', default_account_id: ids.accountId }),
      ],
      [
        'sendShopMessage',
        (ids) => ({ client_message_id: randomUUID(), body: null, photo_ids: [ids.photoId] }),
      ],
    ]
    const routes = new Map(sellerRoutes().map((route) => [route.name, route]))
    for (const [name, body] of cases) {
      const answers = []
      for (const ids of [other.ids, nothing()]) {
        const got = await requestRoute(
          browser,
          routes.get(name)!,
          { ...own.ids, shopSlug: own.slug },
          { body: body(ids), headers: { 'Idempotency-Key': key(), 'If-Match': '"1"' } }
        )
        answers.push({ status: got.status, problem: withoutRequest(got.body) })
      }
      const [foreign, missing] = answers
      assert.oneOf(foreign.status, [404, 422], `${name}: ${JSON.stringify(foreign)}`)
      assert.deepEqual(foreign, missing, name)
    }
    assert.deepEqual(await rowsOf(other.shopId), before)
  })

  // The answers that no ID in the path narrows: a query that lost its shop would show itself here.
  test('T-SEC-001 no page, list or total of the shop holds a record of another shop', async ({
    assert,
  }) => {
    // The other shop is the older one, so a read without its scope finds that one first.
    const other = await shopWithEverything(storage)
    const own = await shopWithEverything(storage)
    for (const shop of [other, own]) {
      await db
        .table('shop_logistics_settings')
        .insert({
          shop_id: shop.shopId,
          fulfillment_mode: 'vendor',
          default_account_id: shop.accountId,
          is_enabled: true,
        })
        .onConflict('shop_id')
        .merge()
      const phone = encryptField('+9779812345678', 'shops.grievance_contact_phone_enc')
      await db.from('shops').where('id', shop.shopId).update({ grievance_contact_phone_enc: phone })
    }
    const names = (shop: Shop) => [shop.shopId, shop.slug, shop.ownerId, ...Object.values(shop.ids)]
    const browser = await signIn(own.ownerId)
    const routes = sellerRoutes().filter(
      (route) => route.method === 'GET' && !/:(?!shopSlug)/.test(route.pattern)
    )
    assert.isAbove(routes.length, 20)

    const today = kathmanduDayOf(new Date())
    // The one route that needs a period.
    const asked = routes.map((route) =>
      route.name === 'exportShopSales'
        ? { ...route, pattern: `${route.pattern}?from=${today}&to=${today}` }
        : route
    )
    const answers = new Map<string, string>()
    const leaks: string[] = []
    const seen = new Set<string>()
    for (const route of asked) {
      const { status, text } = await requestRoute(browser, route, { shopSlug: own.slug })
      if (status >= 400) leaks.push(`${route.name} answered ${status}`)
      for (const id of names(other)) if (text.includes(id)) leaks.push(`${route.name} holds ${id}`)
      for (const id of names(own)) if (text.includes(id)) seen.add(id)
      answers.set(route.name, content(text))
    }
    assert.equal(leaks.join('\n'), '')
    // The control: the same kinds of record of the own shop do show.
    for (const kind of ['productId', 'variantId', 'shopOrderNumber', 'conversationId', 'accountId'])
      assert.isTrue(seen.has(own.ids[kind]), kind)

    // A count or a switch names no record. Nothing that happens in another shop may change one.
    const third = await shopWithEverything(storage)
    await db.table('shop_chat_emails').insert({ shop_id: third.shopId, stopped_at: new Date() })
    await db
      .table('shop_shipping_rates')
      .insert({
        shop_id: third.shopId,
        zone_code: 'outside_valley',
        fee_minor: 98700,
        est_min_days: 1,
        est_max_days: 2,
      })
      .onConflict(['shop_id', 'zone_code'])
      .merge()
    // The new product page lists the platform's categories, and the fixture makes one for each shop.
    for (const route of asked.filter(({ name }) => name !== 'seller.products.new')) {
      const { text } = await requestRoute(browser, route, { shopSlug: own.slug })
      if (content(text) !== answers.get(route.name)) leaks.push(`${route.name} changed`)
    }
    assert.equal(leaks.join('\n'), '')
  })
})
