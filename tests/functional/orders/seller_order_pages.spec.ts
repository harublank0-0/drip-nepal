import { readFile } from 'node:fs/promises'
import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import { insertAccountOrder } from '#tests/support/checkout'
import { send, signIn } from '#tests/support/courier_http'
import { testBrowser } from '#tests/support/browser'
import { randomIPv4, type Guest } from '#tests/support/identity'
import { cacheControl, html, visit, type Page } from '#tests/support/inertia_pages'
import { useJobBoss } from '#tests/support/jobs'
import { insertShop, insertUser } from '#tests/support/schema_rows'
import { addMember, createOwnerShop, setShopStatus } from '#tests/support/shops'

/*
 * The seller's order pages, `/seller/{shopSlug}/orders` and `/seller/{shopSlug}/
 * orders/{shopOrderNumber}` (docs/08 §2.5 `seller/orders` and `seller/order`, §7.2;
 * 02 J-12 steps 2 and 3; 07 §4.5 "Page routes", §5.2; R1-S part 6a): what the
 * server decides. They render in the browser in the seller layout; what the
 * browser does with the props (the table and the cards, the filters, focus) is
 * checked in a browser. Orders are inserted row by row (`insertAccountOrder`).
 *
 * - T-ORD-016, the pages: both open for the owner as `seller/orders` and
 *   `seller/order`, as a first visit and as an Inertia visit, never stored
 *   (`private, no-store`) and with encrypted history (T-SEC-043); a guest is sent
 *   to `/login` with the page as `return_to`.
 * - T-SEC-036, their props: the shared props and `orders` (exactly one page of
 *   `listShopOrders`, `items` and `meta`) with `filters` (what the server read from
 *   the URL, the sort in force included); the detail's one prop `order`, exactly
 *   `getShopOrder`'s answer for the same member, the viewer's masked one included
 *   (T-SEC-033). The list reads its filters from the URL with the operation's own
 *   names and pages by its cursor; a parameter it refuses is dropped by a redirect.
 * - T-SEC-001: another shop's number, an unknown one, one the shop never saw and a
 *   number of the wrong shape are the 404 page with no `order` in its props.
 * - T-SEC-030 and T-SEC-031: a `catalog_editor` gets 403; the "orders view" gate.
 * - T-ORD-016, the navigation links "Orders" after Today, in 08 §2.5's order, for
 *   `shop.orders.view` while the gate opens, to the new-orders tab (the layout
 *   renders in the browser, so its source and catalog are read); the Messages entry
 *   of chat part C2 sits after it (seller_messages_page.spec.ts owns its rules).
 */

const SHARED_PROPS = [
  'errors',
  'flash',
  'support',
  'appUrl',
  'theme',
  'user',
  'current_staff',
  'seller_shops',
  'current_shop',
  'current_store',
  'checkout',
  'cart_count',
  'chat',
  'request_id',
]

const listPage = (slug: string) => `/seller/${slug}/orders`
const orderPage = (slug: string, number: string) => `${listPage(slug)}/${number}`
const listApi = (slug: string) => `/api/v1/seller/shops/${slug}/orders`
const orderApi = (slug: string, number: string) => `${listApi(slug)}/${number}`

const HOUR = 60 * 60 * 1000
const hoursAgo = (hours: number) => new Date(Date.now() - hours * HOUR)

// The page object of a first visit, with the history flag the seller surface sets (T-SEC-043).
const encryptsHistory = (page: Page | null) =>
  (page as (Page & { encryptHistory?: boolean }) | null)?.encryptHistory

// A signed-in member of a shop of their own, as the page helpers take a client.
async function member(userId: string): Promise<Guest> {
  return { browser: await signIn(userId), ip: randomIPv4() }
}

async function orderOf(shopId: string, placedAt: Date) {
  const order = await insertAccountOrder(await insertUser(), [shopId], { placedAt })
  return { ...order, shopOrder: order.shopOrders[0] }
}

// A redirect's target, path and query, without the origin.
async function redirectOf(client: Guest, path: string) {
  const response = await client.browser.request(path, { headers: { Accept: 'text/html' } })
  await response.arrayBuffer()
  const location = new URL(response.headers.get('location') ?? '', 'http://localhost')
  return { status: response.status, target: `${location.pathname}${location.search}` }
}

test.group('T-ORD-016 the seller order pages', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })

  test('T-ORD-016 /orders opens for the owner, never stored, its props one page of listShopOrders and the filters it read [T-SEC-036, T-SEC-043]', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    const owner = await member(shop.ownerId)
    await orderOf(shop.shopId, hoursAgo(1))
    await orderOf(shop.shopId, hoursAgo(2))

    const api = await send(owner.browser, 'GET', listApi(shop.slug))
    assert.equal(api.status, 200, api.text)
    const view = await html(owner, listPage(shop.slug))
    assert.equal(view.status, 200)
    assert.equal(view.page?.component, 'seller/orders')
    assert.equal(cacheControl(view), 'private, no-store')
    assert.isTrue(encryptsHistory(view.page), 'T-SEC-043')
    assert.sameMembers(Object.keys(view.page!.props), [...SHARED_PROPS, 'orders', 'filters'])
    assert.deepEqual(view.page?.props.orders, { items: api.body.data, meta: api.body.meta })
    assert.deepEqual(view.page?.props.filters, {
      status: null,
      from: null,
      to: null,
      late: null,
      parcel: null,
      cod_missing: false,
      sold: false,
      channel: null,
      q: null,
      sort: 'created_desc',
      limit: 25,
    })
    assert.lengthOf(api.body.data, 2)

    const visited = await visit(owner, listPage(shop.slug))
    assert.equal(visited.status, 200)
    assert.equal(visited.page.component, 'seller/orders')
    assert.include(cacheControl(visited), 'no-store')
    assert.deepEqual(visited.page.props.orders, { items: api.body.data, meta: api.body.meta })
  })

  test('T-ORD-016 /orders reads its filters from the URL with the operation’s names and pages by its cursor', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    const owner = await member(shop.ownerId)
    await orderOf(shop.shopId, hoursAgo(1))
    await orderOf(shop.shopId, hoursAgo(2))
    await orderOf(shop.shopId, hoursAgo(3))

    const query = 'status=awaiting_acceptance&late=false&limit=2'
    const api = await send(owner.browser, 'GET', `${listApi(shop.slug)}?${query}`)
    assert.equal(api.status, 200, api.text)
    const first = await visit(owner, `${listPage(shop.slug)}?${query}`)
    assert.equal(first.status, 200)
    assert.deepEqual(first.page.props.orders, { items: api.body.data, meta: api.body.meta })
    assert.deepEqual(first.page.props.filters, {
      status: 'awaiting_acceptance',
      from: null,
      to: null,
      late: false,
      parcel: null,
      cod_missing: false,
      sold: false,
      channel: null,
      q: null,
      sort: 'due_asc',
      limit: 2,
    })
    // The page shows a filter in use by these, so they must come back as they were asked.
    const work = await visit(
      owner,
      `${listPage(shop.slug)}?parcel=to_pack&cod_missing=true&sold=true&channel=storefront`
    )
    const asked = work.page.props.filters as Record<string, unknown>
    assert.equal(asked.parcel, 'to_pack')
    assert.isTrue(asked.cod_missing)
    assert.isTrue(asked.sold)
    assert.equal(asked.channel, 'storefront')

    // The API's cursor opens the page's next page, and the other way round.
    const cursor = encodeURIComponent(String(api.body.meta.next_cursor))
    const nextApi = await send(
      owner.browser,
      'GET',
      `${listApi(shop.slug)}?${query}&cursor=${cursor}`
    )
    const nextPage = await visit(owner, `${listPage(shop.slug)}?${query}&cursor=${cursor}`)
    assert.equal(nextPage.status, 200)
    assert.deepEqual(nextPage.page.props.orders, {
      items: nextApi.body.data,
      meta: nextApi.body.meta,
    })
    assert.lengthOf(nextApi.body.data, 1)
  })

  test(
    'T-ORD-016 a parameter /orders refuses is dropped by a redirect to the page without it: {label}'
  )
    .with([
      { label: 'an unknown parameter', query: '?utm_source=mail', expected: '' },
      { label: 'due_asc without its status', query: '?sort=due_asc', expected: '' },
      {
        label: 'an unknown status',
        query: '?status=paused&late=true',
        expected: '?late=true',
      },
      {
        label: 'a to before from',
        query: '?from=2026-11-02&to=2026-11-01',
        expected: '?from=2026-11-02',
      },
      { label: 'a year before 2000', query: '?from=0050-01-01&late=true', expected: '?late=true' },
      { label: 'a foreign cursor', query: '?late=true&cursor=bm9wZQ', expected: '?late=true' },
      { label: 'an unknown step', query: '?parcel=lost&late=true', expected: '?late=true' },
    ])
    .run(async ({ assert }, { query, expected }) => {
      const shop = await createOwnerShop()
      const owner = await member(shop.ownerId)
      const answer = await redirectOf(owner, `${listPage(shop.slug)}${query}`)
      assert.equal(answer.status, 302)
      assert.equal(answer.target, `${listPage(shop.slug)}${expected}`)
    })

  test("T-ORD-016 /orders/{number} opens for the owner, never stored, its props exactly getShopOrder's answer and the courier settings [T-SEC-036, T-SEC-043]", async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    const owner = await member(shop.ownerId)
    const own = await orderOf(shop.shopId, hoursAgo(1))
    const path = orderPage(shop.slug, own.shopOrder.number)

    const api = await send(owner.browser, 'GET', orderApi(shop.slug, own.shopOrder.number))
    assert.equal(api.status, 200, api.text)
    assert.isNotNull(api.body.data.recipient)
    const view = await html(owner, path)
    assert.equal(view.status, 200)
    assert.equal(view.page?.component, 'seller/order')
    assert.equal(cacheControl(view), 'private, no-store')
    assert.isTrue(encryptsHistory(view.page), 'T-SEC-043')
    assert.sameMembers(Object.keys(view.page!.props), [
      ...SHARED_PROPS,
      'order',
      'comments',
      'courier_settings',
    ])
    assert.deepEqual(view.page?.props.order, api.body.data)
    // The settings part of getCourierBookingOptions: a shop with no settings row ships itself.
    assert.deepEqual(view.page?.props.courier_settings, {
      fulfillment_mode: 'manual',
      is_enabled: true,
    })

    const visited = await visit(owner, path)
    assert.equal(visited.status, 200)
    assert.equal(visited.page.component, 'seller/order')
    assert.deepEqual(visited.page.props.order, api.body.data)
  })

  test("T-ORD-121 the order's page opens with its ten newest comments, as listShopOrderComments answers them, and their cursor goes on there [T-SEC-036]", async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    const owner = await member(shop.ownerId)
    const own = await orderOf(shop.shopId, hoursAgo(1))
    const path = orderPage(shop.slug, own.shopOrder.number)
    const comments = `${orderApi(shop.slug, own.shopOrder.number)}/comments`
    const empty = await visit(owner, path)
    assert.deepEqual(empty.page.props.comments, {
      items: [],
      meta: { limit: 10, next_cursor: null, words_hidden: false, shared_with: null },
    })
    await db.table('shop_order_comments').multiInsert(
      Array.from({ length: 12 }, (_, index) => ({
        shop_id: shop.shopId,
        shop_order_id: own.shopOrder.id,
        audience: 'team',
        author_type: 'shop',
        author_user_id: shop.ownerId,
        body: `note ${index + 1}`,
        written_at: hoursAgo(1 - index / 100),
      }))
    )
    // The page's own address says nothing about them.
    const view = await visit(owner, `${path}?limit=2&audience=courier`)
    assert.equal(view.status, 200)
    const api = await send(owner.browser, 'GET', `${comments}?limit=10`)
    assert.equal(api.status, 200, api.text)
    assert.lengthOf(api.body.data, 10)
    const shown = view.page.props.comments as {
      items: { body: string }[]
      meta: { next_cursor: string }
    }
    assert.deepEqual(shown, { items: api.body.data, meta: api.body.meta })
    assert.equal(shown.items[0].body, 'note 12')
    const rest = await send(
      owner.browser,
      'GET',
      `${comments}?limit=50&cursor=${encodeURIComponent(shown.meta.next_cursor)}`
    )
    assert.equal(rest.status, 200, rest.text)
    assert.deepEqual(
      rest.body.data.map((item: { body: string }) => item.body),
      ['note 2', 'note 1']
    )
    // A viewer gets the rows without a word of them.
    const viewer = await member(await addMember(shop.shopId, 'viewer'))
    const theirs = await visit(viewer, path)
    const hidden = theirs.page.props.comments as { items: { body: null }[]; meta: object }
    assert.lengthOf(hidden.items, 10)
    assert.isTrue(hidden.items.every((item) => item.body === null))
    assert.include(hidden.meta, { words_hidden: true })
  })

  test("T-SEC-033 the viewer's order page carries the masked recipient only, as getShopOrder answers the viewer", async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    const viewer = await member(await addMember(shop.shopId, 'viewer'))
    const own = await orderOf(shop.shopId, hoursAgo(1))
    const api = await send(viewer.browser, 'GET', orderApi(shop.slug, own.shopOrder.number))
    assert.equal(api.status, 200, api.text)
    assert.isNull(api.body.data.recipient)
    const visited = await visit(viewer, orderPage(shop.slug, own.shopOrder.number))
    assert.equal(visited.status, 200)
    assert.deepEqual(visited.page.props.order, api.body.data)
    // A viewer may not book: no courier settings (T-SEC-030, R1-S part 6c-ii).
    assert.notProperty(visited.page.props, 'courier_settings')
    const order = (visited.page.props.order as { recipient_masked: unknown }).recipient_masked
    assert.deepEqual(order, api.body.data.recipient_masked)
  })

  test(
    'T-SEC-030 the courier settings go to every role that may book, under the orders process gate: {label}'
  )
    .with([
      { label: 'a manager', role: 'manager', status: null, mode: null, expected: true },
      {
        label: 'an order fulfiller',
        role: 'order_fulfiller',
        status: null,
        mode: null,
        expected: true,
      },
      { label: 'a viewer', role: 'viewer', status: null, mode: null, expected: false },
      {
        label: 'the owner of a frozen shop',
        role: 'owner',
        status: 'suspended' as const,
        mode: 'frozen' as const,
        expected: false,
      },
    ])
    .run(async ({ assert }, { role, status, mode, expected }) => {
      const shop = await createOwnerShop()
      const own = await orderOf(shop.shopId, hoursAgo(1))
      const userId = role === 'owner' ? shop.ownerId : await addMember(shop.shopId, role)
      if (status) await setShopStatus(shop.shopId, status, mode)
      const view = await html(await member(userId), orderPage(shop.slug, own.shopOrder.number))
      assert.equal(view.status, 200)
      if (expected) assert.property(view.page!.props, 'courier_settings')
      else assert.notProperty(view.page!.props, 'courier_settings')
    })

  test("T-SEC-001 /orders/{number} is the 404 page for another shop's number, an unknown one, one the shop never saw and a malformed one", async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    const owner = await member(shop.ownerId)
    const elsewhere = await orderOf(await insertShop(), hoursAgo(1))
    const unseen = await orderOf(shop.shopId, hoursAgo(2))
    await db
      .from('shop_orders')
      .where('id', unseen.shopOrder.id)
      .update({ status: 'awaiting_payment', acceptance_due_at: null })
    const misses: [string, string][] = [
      ["another shop's number", orderPage(shop.slug, elsewhere.shopOrder.number)],
      ['an unknown number', orderPage(shop.slug, 'DN-ZZZZZZZ-1')],
      ['a shop order awaiting payment', orderPage(shop.slug, unseen.shopOrder.number)],
      ['an order number without its position', orderPage(shop.slug, elsewhere.number)],
      ['lowercase letters', orderPage(shop.slug, unseen.shopOrder.number.toLowerCase())],
    ]
    for (const [label, path] of misses) {
      const view = await html(owner, path)
      assert.equal(view.status, 404, label)
      assert.equal(view.page?.component, 'errors/not_found', label)
      assert.notProperty(view.page!.props, 'order', label)
    }
  })

  test(
    'T-SEC-030 a catalog_editor gets 403 on both pages; every role with shop.orders.view opens them: {role}'
  )
    .with([
      { role: 'manager', expected: 200 },
      { role: 'order_fulfiller', expected: 200 },
      { role: 'viewer', expected: 200 },
      { role: 'catalog_editor', expected: 403 },
    ])
    .run(async ({ assert }, { role, expected }) => {
      const shop = await createOwnerShop()
      const client = await member(await addMember(shop.shopId, role))
      const own = await orderOf(shop.shopId, hoursAgo(1))
      for (const path of [listPage(shop.slug), orderPage(shop.slug, own.shopOrder.number)]) {
        const view = await html(client, path)
        assert.equal(view.status, expected, path)
      }
    })

  test('T-SEC-031 the pages follow the orders view gate: {status} {mode}')
    .with([
      { status: 'pending_review' as const, mode: null, expected: 403 },
      { status: 'closed' as const, mode: null, expected: 403 },
      { status: 'suspended' as const, mode: 'frozen' as const, expected: 200 },
    ])
    .run(async ({ assert }, { status, mode, expected }) => {
      const shop = await createOwnerShop()
      const owner = await member(shop.ownerId)
      const own = await orderOf(shop.shopId, hoursAgo(1))
      await setShopStatus(shop.shopId, status, mode)
      for (const path of [listPage(shop.slug), orderPage(shop.slug, own.shopOrder.number)]) {
        const view = await html(owner, path)
        assert.equal(view.status, expected, path)
      }
    })

  test('T-ORD-016 a signed-out visit to {label} goes to /login with the page as return_to')
    .with([{ label: 'the list' }, { label: 'an order' }])
    .run(async ({ assert }, { label }) => {
      const shop = await createOwnerShop()
      const path = label === 'the list' ? listPage(shop.slug) : orderPage(shop.slug, 'DN-4K7Q2M9-1')
      const response = await testBrowser().request(path, { headers: { Accept: 'text/html' } })
      await response.arrayBuffer()
      assert.equal(response.status, 302)
      const location = new URL(response.headers.get('location') ?? '', 'http://localhost')
      assert.equal(location.pathname, '/login')
      assert.equal(location.searchParams.get('return_to'), path)
    })

  test('T-ORD-016 the seller navigation links "Orders" after Today, for shop.orders.view while the orders view gate opens, to the new-orders tab', async ({
    assert,
  }) => {
    const source = await readFile(app.makePath('inertia/components/seller/seller_nav.ts'), 'utf8')
    const routes = [...source.matchAll(/route: '(seller\.[a-z_]+)'/g)].map((match) => match[1])
    assert.deepEqual(routes, [
      'seller.overview',
      'seller.orders',
      'seller.delivery',
      'seller.products',
      'seller.inventory',
      'seller.reports',
      'seller.finance',
      'seller.messages',
      'seller.shipping',
      'seller.settings',
    ])
    const item = /route: 'seller\.orders',[\s\S]*?\n {2}\}/.exec(source)?.[0] ?? ''
    assert.include(item, "label: 'seller.nav.orders'")
    assert.include(item, "permission: 'shop.orders.view'")
    assert.include(item, 'opens: ordersViewable')
    assert.include(item, "qs: { status: 'awaiting_acceptance' }")
    assert.include(item, "'seller/orders', 'seller/order'")
    const catalog = JSON.parse(
      await readFile(app.makePath('resources/lang/en/seller.json'), 'utf8')
    ) as Record<string, string>
    assert.equal(catalog['nav.orders'], 'Orders')
  })
})
