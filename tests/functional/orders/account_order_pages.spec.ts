import { readFile } from 'node:fs/promises'
import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import { resetDeliveryFeeCache } from '#modules/logistics/delivery_fee'
import { resetCheckoutStatusCache } from '#modules/platform/settings'
import {
  call,
  customer,
  forgetMade,
  insertAccountOrder,
  placedAccountOrder,
  placedGuestOrder,
} from '#tests/support/checkout'
import { testBrowser } from '#tests/support/browser'
import { cacheControl, html, visit, type Page } from '#tests/support/inertia_pages'
import { useJobBoss } from '#tests/support/jobs'
import { setShopStatus } from '#tests/support/shops'

/*
 * The account's order pages, `/account/orders` and `/account/orders/{orderNumber}`
 * (docs/08 §2.4 `account/orders` and `account/order`; 02 J-07 steps 1 and 2; 07
 * §4.6; R1-S part 5c), rendered in the browser in the account layout, and the
 * order-complete page's link to them. Orders are placed through the real
 * `placeOrder` (`placedAccountOrder`, `placedGuestOrder`) or inserted row by row
 * (`insertAccountOrder`). What the browser does once a page renders (the cards,
 * the links, focus) is checked in a browser; what the server decides is here.
 *
 * - T-ORD-015, the pages: both open for the order's customer as `account/orders`
 *   and `account/order`, as a first visit and as an Inertia visit, never stored
 *   (`private, no-store`) and with encrypted history (T-SEC-043); their props are
 *   exactly what `listMyOrders` (`orders`, `next_cursor`) and `getMyOrder`
 *   (`order`) answer, a later page included; a parameter the list refuses is
 *   dropped by a redirect.
 * - T-ORD-015, who reads the detail (T-SEC-002): another customer, an unknown
 *   number and a number of the wrong shape get the 404 page with no `order` in its
 *   props; a signed-out visit to either page goes to `/login` with the page as
 *   `return_to`.
 * - T-ORD-015, the account navigation links "Orders" after the profile, in 08
 *   §2.4's order (the layout renders in the browser, so its source and catalog are
 *   read).
 * - T-ORD-015, the order-complete page (server-rendered) links "View your order" to
 *   `/account/orders/{number}` for a signed-in customer, never for a guest.
 */

const LIST_PAGE = '/account/orders'
const pagePathOf = (number: string) => `/account/orders/${number}`
const apiPathOf = (number: string) => `/api/v1/me/orders/${number}`

const DAY = 24 * 60 * 60 * 1000
const daysAgo = (days: number) => new Date(Date.now() - days * DAY)

// The page object of a first visit, with the history flag the account surface sets (T-SEC-043).
const encryptsHistory = (page: Page | null) =>
  (page as (Page & { encryptHistory?: boolean }) | null)?.encryptHistory

test.group('T-ORD-015 the account order pages', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    resetDeliveryFeeCache()
    resetCheckoutStatusCache()
    return () => {
      resetDeliveryFeeCache()
      resetCheckoutStatusCache()
    }
  })
  group.each.teardown(forgetMade)

  test("T-ORD-015 /account/orders opens for the customer, never stored, its props exactly listMyOrders' answer, a later page included", async ({
    assert,
  }) => {
    const placed = await placedAccountOrder()
    const older = await insertAccountOrder(placed.user.id, [placed.w.shop.shopId], {
      placedAt: daysAgo(1),
    })

    const api = await call(placed.client, 'GET', '/api/v1/me/orders')
    assert.equal(api.status, 200, api.text)
    const view = await html(placed.client, LIST_PAGE)
    assert.equal(view.status, 200)
    assert.equal(view.page?.component, 'account/orders')
    assert.include(cacheControl(view), 'no-store')
    assert.isTrue(encryptsHistory(view.page), 'T-SEC-043')
    assert.deepEqual(view.page?.props.orders, api.body.data)
    assert.equal(view.page?.props.next_cursor, api.body.meta.next_cursor)
    assert.lengthOf(api.body.data, 2)

    const visited = await visit(placed.client, LIST_PAGE)
    assert.equal(visited.status, 200)
    assert.equal(visited.page.component, 'account/orders')
    assert.include(cacheControl(visited), 'no-store')
    assert.deepEqual(visited.page.props.orders, api.body.data)

    // One at a time: the page follows the operation's cursor.
    const firstApi = await call(placed.client, 'GET', '/api/v1/me/orders?limit=1')
    const firstPage = await visit(placed.client, `${LIST_PAGE}?limit=1`)
    assert.deepEqual(firstPage.page.props.orders, firstApi.body.data)
    assert.equal(firstPage.page.props.next_cursor, firstApi.body.meta.next_cursor)
    const cursor = encodeURIComponent(String(firstApi.body.meta.next_cursor))
    const secondApi = await call(placed.client, 'GET', `/api/v1/me/orders?limit=1&cursor=${cursor}`)
    const secondPage = await visit(placed.client, `${LIST_PAGE}?limit=1&cursor=${cursor}`)
    assert.deepEqual(secondPage.page.props.orders, secondApi.body.data)
    assert.deepEqual(
      (secondPage.page.props.orders as { number: string }[]).map((order) => order.number),
      [older.number]
    )
    assert.isNull(secondPage.page.props.next_cursor)
  })

  test('T-ORD-015 /account/orders without orders has an empty list', async ({ assert }) => {
    const { client } = await customer()
    const visited = await visit(client, LIST_PAGE)
    assert.equal(visited.status, 200)
    assert.deepEqual(visited.page.props.orders, [])
    assert.isNull(visited.page.props.next_cursor)
  })

  test('T-ORD-015 a parameter /account/orders refuses is dropped by a redirect to the page without it', async ({
    assert,
  }) => {
    const { client } = await customer()
    const response = await client.browser.request(`${LIST_PAGE}?status=placed`, {
      headers: { 'Accept': 'text/html', 'X-Forwarded-For': client.ip },
    })
    await response.arrayBuffer()
    assert.equal(response.status, 302)
    assert.equal(response.headers.get('location'), LIST_PAGE)
  })

  test("T-ORD-015 /account/orders/{number} opens for the customer, never stored, its prop exactly getMyOrder's answer", async ({
    assert,
  }) => {
    const placed = await placedAccountOrder()
    const path = pagePathOf(placed.number)

    const api = await call(placed.client, 'GET', apiPathOf(placed.number))
    assert.equal(api.status, 200, api.text)
    const view = await html(placed.client, path)
    assert.equal(view.status, 200)
    assert.equal(view.page?.component, 'account/order')
    assert.include(cacheControl(view), 'no-store')
    assert.isTrue(encryptsHistory(view.page), 'T-SEC-043')
    assert.deepEqual(view.page?.props.order, api.body.data)

    const visited = await visit(placed.client, path)
    assert.equal(visited.status, 200)
    assert.equal(visited.page.component, 'account/order')
    assert.include(cacheControl(visited), 'no-store')
    assert.deepEqual(visited.page.props.order, api.body.data)
  })

  test('T-ORD-015 /account/orders/{number} says whether each package’s shop takes chats beside `order`, never the shop’s status, and `order` stays exactly getMyOrder’s answer (T-UI-072)', async ({
    assert,
  }) => {
    const placed = await placedAccountOrder()
    const path = pagePathOf(placed.number)
    const slug = placed.w.shop.slug
    // What a customer may not learn (07 §4.4). `order` has its own `rejected_quantity` and the
    // package's own status, so the words are looked for in the second prop and in what the order
    // says of the shop (its slug, name and social links).
    const WORDS = /suspended|closed|pending_review|rejected/
    const aboutShop = (page: Page) => {
      const order = page.props.order as {
        shop_orders: { shop: unknown; shop_social: unknown }[]
      }
      return JSON.stringify([
        page.props.shops_active,
        order.shop_orders.map((entry) => [entry.shop, entry.shop_social]),
      ])
    }

    const api = await call(placed.client, 'GET', apiPathOf(placed.number))
    assert.equal(api.status, 200, api.text)
    // The API's shop is `ShopSummary`: no status. The page's second prop holds a boolean.
    assert.deepEqual(api.body.data.shop_orders[0].shop, { slug, name: placed.w.shop.name })
    const view = await html(placed.client, path)
    assert.deepEqual(view.page?.props.shops_active, { [slug]: true })
    assert.deepEqual(view.page?.props.order, api.body.data)
    assert.notProperty(view.page!.props, 'shop_statuses')

    // A shop that is not active is `false` on the next read, as a visit too, whichever status it
    // has, and the page never says which.
    for (const status of ['suspended', 'closed', 'pending_review', 'rejected'] as const) {
      await setShopStatus(placed.w.shop.shopId, status)
      const after = await call(placed.client, 'GET', apiPathOf(placed.number))
      const read = await html(placed.client, path)
      assert.deepEqual(read.page?.props.shops_active, { [slug]: false }, status)
      assert.deepEqual(read.page?.props.order, after.body.data, status)
      assert.notMatch(aboutShop(read.page!), WORDS, status)
      const visited = await visit(placed.client, path)
      assert.deepEqual(visited.page.props.shops_active, { [slug]: false }, status)
      assert.notMatch(aboutShop(visited.page), WORDS, status)
    }

    // Another customer gets the 404 page with nothing of the shop.
    const other = await customer()
    const miss = await html(other.client, path)
    assert.equal(miss.status, 404)
    assert.notProperty(miss.page!.props, 'shops_active')
  })

  test('T-ORD-015 /account/orders/{number} is the 404 page for another customer, an unknown number and a malformed one [T-SEC-002]', async ({
    assert,
  }) => {
    const placed = await placedAccountOrder()
    const other = await customer()
    const misses: [string, string][] = [
      ["another customer's order", pagePathOf(placed.number)],
      ['an unknown number', pagePathOf('DN-ZZZZZZZ')],
      ['lowercase letters', pagePathOf(placed.number.toLowerCase())],
      ['a package number', `${pagePathOf(placed.number)}-1`],
    ]
    for (const [label, path] of misses) {
      const view = await html(other.client, path)
      assert.equal(view.status, 404, label)
      assert.equal(view.page?.component, 'errors/not_found', label)
      assert.notProperty(view.page!.props, 'order', label)
    }
    const visited = await visit(other.client, pagePathOf(placed.number))
    assert.equal(visited.status, 404)
    assert.equal(visited.page.component, 'errors/not_found')
    assert.notProperty(visited.page.props, 'order')

    // The owner still reads it.
    const own = await html(placed.client, pagePathOf(placed.number))
    assert.equal(own.status, 200)
  })

  test('T-ORD-015 a signed-out visit to {label} goes to /login with the page as return_to')
    .with([{ label: 'the list' }, { label: 'an order' }])
    .run(async ({ assert }, { label }) => {
      const path = label === 'the list' ? LIST_PAGE : pagePathOf('DN-4K7Q2M9')
      const response = await testBrowser().request(path, { headers: { Accept: 'text/html' } })
      await response.arrayBuffer()
      assert.equal(response.status, 302)
      const location = new URL(response.headers.get('location') ?? '', 'http://localhost')
      assert.equal(location.pathname, '/login')
      assert.equal(location.searchParams.get('return_to'), path)
    })

  test('T-ORD-015 the account navigation links "Orders" after the profile, in the order of 08 §2.4', async ({
    assert,
  }) => {
    const source = await readFile(
      app.makePath('inertia/components/account/account_nav.tsx'),
      'utf8'
    )
    const routes = [...source.matchAll(/route="(account\.[a-z_]+)"/g)].map((match) => match[1])
    assert.deepEqual(routes, [
      'account.overview',
      'account.orders',
      'account.addresses',
      'account.security',
    ])
    assert.include(source, "t('account.nav.orders')")
    const catalog = JSON.parse(
      await readFile(app.makePath('resources/lang/en/account.json'), 'utf8')
    ) as Record<string, string>
    assert.equal(catalog['nav.orders'], 'Orders')
  })

  test('T-ORD-015 the order-complete page links "View your order" to the account order page for a signed-in customer, never for a guest', async ({
    assert,
  }) => {
    const account = await placedAccountOrder()
    const signedIn = await html(account.client, `/checkout/complete/${account.number}`)
    assert.equal(signedIn.status, 200)
    const link = /<a\b[^>]*>View your order<\/a>/.exec(signedIn.markup)?.[0] ?? ''
    assert.isNotEmpty(link, 'the "View your order" link')
    assert.include(link, `href="${pagePathOf(account.number)}"`)

    const guest = await placedGuestOrder()
    const guestView = await html(guest.client, `/checkout/complete/${guest.number}`)
    assert.equal(guestView.status, 200)
    assert.notInclude(guestView.markup, 'View your order')
    assert.notInclude(guestView.markup, '/account/orders/')
  })
})
