import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { appUrl } from '#config/storefront'
import { FACTORY_PASSWORD, UserFactory } from '#database/factories/user_factory'
import { resetDeliveryFeeCache } from '#modules/logistics/delivery_fee'
import { resetCheckoutStatusCache } from '#modules/platform/settings'
import { orderConfirmation } from '#modules/orders/queries'
import { formatNPR } from '#shared/format/money'
import { testBrowser } from '#tests/support/browser'
import { world } from '#tests/support/catalog'
import {
  PHONE,
  PLACE,
  addLine,
  call,
  cartOfToken,
  cartOfUser,
  customer,
  forgetMade,
  guestPlaceBody,
  npr,
  orderLines,
  placeBody,
  savedAddress,
  tee,
  tokenOf,
  visitor,
  withCartCookie,
} from '#tests/support/checkout'
import { key } from '#tests/support/courier_http'
import { LOG_IN_PATH, forgetLogin, postJson, type Guest } from '#tests/support/identity'
import { useJobBoss } from '#tests/support/jobs'
import { publishedPlain } from '#tests/support/storefront_products'

/*
 * The order-complete page `/checkout/complete/{orderNumber}` (docs/08 §2.2, §3.1;
 * 02 J-05, AC-J05-01; 01 AC-FR-CHK-004-4; 06 §13.4; 07 §3.2, §4.6; R1-S part
 * 4g-i). Orders are placed through the real `placeOrder` (`tee`: black M twice and
 * white M once at the valley's zone rate: 399700 to pay, one shop order), by a
 * signed-in customer and by guests, each on a client network of its own. What the
 * browser does after it renders (the focus on the heading, the copy of the
 * number) is checked in a browser; the list a guest's session keeps is the unit
 * test of tests/unit/checkout/guest_orders.spec.ts.
 *
 * - T-CHK-017 (new), the page for the order's account: 200 as an Inertia visit and
 *   as server HTML, with the order's snapshots (the number, the time, each shop
 *   order's lines, fee, total, cash to pay, confirmation deadline and estimate, the
 *   district, the grand total, `has_email`), no name, phone, street or email
 *   address, never stored (`no-store`) and `noindex`; a reload answers the same;
 *   with two shop orders, both and the note that each shop sends its own package.
 * - T-CHK-017, the guest: the browser that placed the order reads it, with
 *   `has_email` false when no email was given and true when one was; a replayed 201
 *   in a new session lists the number too; another customer, another guest's
 *   browser, a guest order read by an account, the guest after signing in, an
 *   unknown number and a malformed one all get the same 404 page, with no order in
 *   its props.
 *
 * The limiter store commits on its own connection, so each test deletes the keys
 * it made (docs/10 §3.3).
 */

const TOTAL = 399700
const TITLE = 'Organic cotton crew tee'
const UNKNOWN = '/checkout/complete/DN-ZZZZZZZ'

const place = (client: Guest, body: unknown, options: { key?: string; token?: string } = {}) =>
  call(client, 'POST', PLACE, body, {
    'Idempotency-Key': options.key ?? key(),
    ...(options.token ? withCartCookie(client, options.token) : {}),
  })

type Money = { amount_minor: number; currency: string }
type Page = { component: string; props: Record<string, unknown> }
type ShopOrderProps = {
  number: string
  shop_name: string
  total: Money
  cod_amount: Money | null
  confirm_by: string | null
  cancelled: boolean
  arriving: boolean
}
type OrderProps = {
  number: string
  district_name: string | null
  has_email: boolean
  grand_total: Money
  shop_orders: ShopOrderProps[]
}

const orderOf = (page: Page | null) => page!.props.order as OrderProps
const cacheControl = (response: { headers: Headers }) => response.headers.get('cache-control') ?? ''

// A page as a first visit gets it: the status, the headers, the markup without the page's data, and that data.
async function html(client: Guest, path: string) {
  const response = await client.browser.request(path, {
    headers: { 'Accept': 'text/html', 'X-Forwarded-For': client.ip },
  })
  const text = await response.text()
  const json = /<script data-page="app" type="application\/json">([^<]*)<\/script>/.exec(text)?.[1]
  return {
    status: response.status,
    headers: response.headers,
    markup: text.replaceAll(/<script[\s\S]*?<\/script>/g, '').replaceAll(/data-page="[^"]*"/g, ''),
    page: JSON.parse(json ?? 'null') as Page | null,
  }
}

// The Inertia version of the build, which a client-side visit must send.
let inertiaVersion: string | null = null
async function versionOfBuild() {
  if (inertiaVersion === null) {
    const response = await testBrowser().request('/login', { headers: { Accept: 'text/html' } })
    inertiaVersion = /"version":"([^"]*)"/.exec(await response.text())?.[1] ?? ''
  }
  return inertiaVersion
}

// A client-side navigation to `path`: the page as Inertia's JSON answer.
async function visit(client: Guest, path: string) {
  const response = await client.browser.request(path, {
    headers: {
      'X-Inertia': 'true',
      'X-Inertia-Version': await versionOfBuild(),
      'X-Forwarded-For': client.ip,
    },
  })
  return {
    status: response.status,
    headers: response.headers,
    page: (await response.json()) as Page,
  }
}

// The status alone of a first visit and of a client-side one.
async function htmlStatus(client: Guest, path: string) {
  const response = await html(client, path)
  return response.status
}

async function visitStatus(client: Guest, path: string) {
  const response = await visit(client, path)
  return response.status
}

const pathOf = (number: string) => `/checkout/complete/${number}`

// The district the tests deliver to (Kathmandu, 306), as the snapshot names it.
const kathmandu = async () => {
  const district = await db.from('districts').where('code', '306').firstOrFail()
  return district.name_en as string
}

// The signed-in customer: black M twice and white M once of the tee shop, one saved address.
async function userScenario() {
  const t = await tee()
  const { user, client } = await customer()
  const bmLine = await addLine(client, t.bm, 2)
  const wmLine = await addLine(client, t.wm, 1)
  await orderLines([bmLine, wmLine])
  const addressId = await savedAddress(client)
  const cart = await cartOfUser(user.id)
  return { ...t, user, client, addressId, cart }
}

async function placeAsUser(s: Awaited<ReturnType<typeof userScenario>>) {
  const response = await place(s.client, placeBody(s.addressId, TOTAL, s.cart.version))
  if (response.status !== 201) throw new Error(`placeOrder answered ${response.status}`)
  return response.body.data as { number: string; next_action: { url: string } }
}

// The standard guest: the same cart, held under a cart cookie.
async function guestScenario() {
  const t = await tee()
  const client = await visitor()
  const bmLine = await addLine(client, t.bm, 2)
  const wmLine = await addLine(client, t.wm, 1)
  await orderLines([bmLine, wmLine])
  const { token } = tokenOf(client)
  const cart = await cartOfToken(token)
  return { ...t, client, token, cart }
}
type GuestScenario = Awaited<ReturnType<typeof guestScenario>>

// The guest as a body carries them; `overrides` replaces members of it.
const contact = (overrides: Record<string, unknown> = {}) => ({
  name: 'Sita Shrestha',
  phone: PHONE,
  email: 'sita@example.com',
  age_confirmed: true,
  ...overrides,
})

async function placeAsGuest(s: GuestScenario, overrides: Record<string, unknown> = {}) {
  const response = await place(s.client, guestPlaceBody(TOTAL, s.cart.version, overrides))
  if (response.status !== 201) throw new Error(`placeOrder answered ${response.status}`)
  return response.body.data as { number: string }
}

const signIns: { email: string; ip: string }[] = []
async function forgetSignIns() {
  for (const { email, ip } of signIns.splice(0)) await forgetLogin(email, ip)
}

test.group('T-CHK-017 the order-complete page', (group) => {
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
  group.each.teardown(async () => {
    await forgetMade()
    await forgetSignIns()
  })

  test('T-CHK-017 the order account reads the page as an Inertia visit and as server HTML: the order as placed, never stored and noindex, the same on a reload [AC-FR-CHK-004-4, AC-J05-01]', async ({
    assert,
  }) => {
    const s = await userScenario()
    const placed = await placeAsUser(s)
    const path = pathOf(placed.number)
    assert.equal(placed.next_action.url, path)
    const order = await db.from('orders').where('number', placed.number).firstOrFail()
    const shopOrder = await db.from('shop_orders').where('order_id', order.id).firstOrFail()
    const district = await kathmandu()

    const expected = {
      number: placed.number,
      placed_at: order.placed_at.toISOString(),
      payment_method: 'cod',
      grand_total: npr(TOTAL),
      district_name: district,
      has_email: true,
      shop_orders: [
        {
          number: `${placed.number}-1`,
          shop_name: s.w.shop.name,
          shop_social: { whatsapp: null, instagram: null, tiktok: null, facebook: null },
          lines: [
            {
              title: TITLE,
              variant_label: 'Colour: Black / Size: M',
              quantity: 2,
              rejected_quantity: 0,
              line_total: npr(259800),
              image: null,
            },
            {
              title: TITLE,
              variant_label: 'Colour: White / Size: M',
              quantity: 1,
              rejected_quantity: 0,
              line_total: npr(129900),
              image: null,
            },
          ],
          shipping_fee: npr(10000),
          total: npr(TOTAL),
          not_supplied: null,
          cod_amount: npr(TOTAL),
          est_min_days: 0,
          est_max_days: 1,
          confirm_by: shopOrder.acceptance_due_at.toISOString(),
          cancelled: false,
          arriving: true,
        },
      ],
    }

    const visited = await visit(s.client, path)
    assert.equal(visited.status, 200)
    assert.equal(visited.page.component, 'storefront/checkout_complete')
    // Every member is listed: nothing else of the order, and nothing personal, follows into the page.
    assert.deepEqual(visited.page.props.order, expected)
    assert.deepEqual(visited.page.props.seo, { canonical: `${appUrl}${path}` })
    assert.include(cacheControl(visited), 'no-store')
    assert.equal(visited.headers.get('x-robots-tag'), 'noindex')
    const printed = JSON.stringify(visited.page.props.order)
    for (const personal of ['Sita Shrestha', 'Thamel', PHONE, s.user.email]) {
      assert.notInclude(printed, personal)
    }

    // The same page as the server renders it for a first visit.
    const view = await html(s.client, path)
    assert.equal(view.status, 200)
    assert.equal(view.page?.component, 'storefront/checkout_complete')
    assert.deepEqual(view.page?.props.order, expected)
    assert.include(cacheControl(view), 'no-store')
    assert.equal(view.headers.get('x-robots-tag'), 'noindex')
    assert.include(view.markup, 'name="robots" content="noindex"')
    const text = view.markup
    for (const shown of [
      'Thank you. Your order is placed.',
      'Order number',
      placed.number,
      s.w.shop.name,
      `Package ${placed.number}-1`,
      TITLE,
      'Colour: Black / Size: M',
      'Colour: White / Size: M',
      'Qty 2',
      'Qty 1',
      formatNPR(259800),
      formatNPR(129900),
      formatNPR(10000),
      `Pay ${formatNPR(TOTAL)} in cash when this package arrives.`,
      'The shop confirms your order by',
      'Estimated delivery: within 1 day',
      `Delivering to ${district}`,
      'sending these details to your email.',
      'Total to pay in cash',
    ]) {
      assert.include(text, shown)
    }
    assert.match(text, /<a[^>]*href="\/"[^>]*>Continue shopping<\/a>/)
    // One shop order: no note about separate packages, and nothing personal is printed.
    assert.notInclude(text, 'Each shop sends its own package')
    for (const personal of ['Sita Shrestha', 'Thamel', PHONE]) {
      assert.notInclude(text, personal)
    }

    // A reload shows the same order (the page reads, it changes nothing).
    const again = await visit(s.client, path)
    assert.equal(again.status, 200)
    assert.equal(again.page.component, 'storefront/checkout_complete')
    assert.deepEqual(again.page.props.order, expected)
    assert.lengthOf(await db.from('orders').where('number', placed.number), 1)
  })

  test('T-CHK-017 with two shop orders the page shows both, in the order of their numbers, and says each shop sends its own package', async ({
    assert,
  }) => {
    const first = await tee()
    const second = await world()
    const plain = await publishedPlain(second, { priceMinor: 350000, onHand: 5 })
    const { user, client } = await customer()
    const bmLine = await addLine(client, first.bm, 2)
    const wmLine = await addLine(client, first.wm, 1)
    const plLine = await addLine(client, plain.variants.get('PL')!, 1)
    await orderLines([bmLine, wmLine, plLine])
    const addressId = await savedAddress(client)
    const cart = await cartOfUser(user.id)
    const response = await place(client, placeBody(addressId, 759700, cart.version))
    assert.equal(response.status, 201, response.text)
    const number = response.body.data.number as string

    const view = await html(client, pathOf(number))
    assert.equal(view.status, 200)
    const order = orderOf(view.page)
    assert.deepEqual(order.grand_total, npr(759700))
    assert.deepEqual(
      order.shop_orders.map((shopOrder) => [
        shopOrder.number,
        shopOrder.shop_name,
        shopOrder.total,
        shopOrder.cod_amount,
      ]),
      [
        [`${number}-1`, first.w.shop.name, npr(TOTAL), npr(TOTAL)],
        [`${number}-2`, second.shop.name, npr(360000), npr(360000)],
      ]
    )
    for (const shown of [
      'Each shop sends its own package, and you pay each courier for its package.',
      `Package ${number}-1`,
      `Package ${number}-2`,
      first.w.shop.name,
      second.shop.name,
      `Pay ${formatNPR(TOTAL)} in cash when this package arrives.`,
      `Pay ${formatNPR(360000)} in cash when this package arrives.`,
    ]) {
      assert.include(view.markup, shown)
    }
  })

  test('T-CHK-017 another customer, a guest, an unknown number and a malformed one all get the same 404 page, with no order in its props [T-SEC-001]', async ({
    assert,
  }) => {
    const s = await userScenario()
    const placed = await placeAsUser(s)
    const path = pathOf(placed.number)
    const other = await customer()
    const stranger = await visitor()

    const unknown = await html(stranger, UNKNOWN)
    assert.equal(unknown.status, 404)
    assert.equal(unknown.page?.component, 'errors/not_found')

    const misses: [string, Guest, string][] = [
      ['another customer', other.client, path],
      ['a guest with no list', stranger, path],
      ['an unknown number, for the order account', s.client, UNKNOWN],
      ['a letter outside the alphabet (I, L, O, U)', s.client, '/checkout/complete/DN-ILOU123'],
      ['lowercase letters', s.client, path.toLowerCase()],
      ['a number too short', s.client, '/checkout/complete/DN-ABC'],
      ['a number too long', s.client, `${path}A`],
    ]
    for (const [label, client, missPath] of misses) {
      const view = await html(client, missPath)
      assert.equal(view.status, unknown.status, label)
      assert.equal(view.page?.component, unknown.page?.component, label)
      assert.notProperty(view.page!.props, 'order', label)
    }
    // An Inertia visit gets the same answer.
    const visited = await visit(other.client, path)
    assert.equal(visited.status, 404)
    assert.equal(visited.page.component, 'errors/not_found')
    assert.notProperty(visited.page.props, 'order')
    // The order account still reads its order.
    assert.equal(await htmlStatus(s.client, path), 200)
  })

  test('T-CHK-017 a guest reads the order from the browser that placed it, with has_email false when no email was given and true when one was [AC-J05-01]', async ({
    assert,
  }) => {
    const s = await guestScenario()
    const placed = await placeAsGuest(s, { guest: contact({ email: undefined }) })
    const path = pathOf(placed.number)
    const district = await kathmandu()

    const view = await html(s.client, path)
    assert.equal(view.status, 200)
    assert.equal(view.page?.component, 'storefront/checkout_complete')
    const order = orderOf(view.page)
    assert.deepEqual(
      {
        number: order.number,
        has_email: order.has_email,
        grand_total: order.grand_total,
        district_name: order.district_name,
      },
      {
        number: placed.number,
        has_email: false,
        grand_total: npr(TOTAL),
        district_name: district,
      }
    )
    assert.deepEqual(order.shop_orders[0].cod_amount, npr(TOTAL))
    assert.include(cacheControl(view), 'no-store')
    assert.equal(view.headers.get('x-robots-tag'), 'noindex')
    // No email was sent, and the page says so; the order number is the way back.
    assert.include(view.markup, 'give an email address. Keep your order number.')
    assert.notInclude(view.markup, 'sending these details to your email.')
    for (const personal of ['Sita Shrestha', 'Thamel', 'Garden of Dreams', PHONE]) {
      assert.notInclude(view.markup, personal)
    }
    assert.equal(await visitStatus(s.client, path), 200)

    // The same browser places a second order, with an email, under another phone number.
    await addLine(s.client, s.wm, 1)
    const second = tokenOf(s.client)
    const secondCart = await cartOfToken(second.token)
    const response = await place(
      s.client,
      guestPlaceBody(139900, secondCart.version, { guest: contact({ phone: '9810000011' }) })
    )
    assert.equal(response.status, 201, response.text)
    const secondNumber = response.body.data.number as string
    const withEmail = await html(s.client, pathOf(secondNumber))
    assert.equal(withEmail.status, 200)
    assert.equal(orderOf(withEmail.page).has_email, true)
    assert.include(withEmail.markup, 'sending these details to your email.')
    assert.notInclude(withEmail.markup, 'give an email address. Keep your order number.')
    // The first order is still on the list.
    assert.equal(await htmlStatus(s.client, path), 200)
  })

  test('T-CHK-017 another guest browser, and an account, get the 404 page for a guest order', async ({
    assert,
  }) => {
    const s = await guestScenario()
    const placed = await placeAsGuest(s)
    const path = pathOf(placed.number)
    const unknown = await html(await visitor(), UNKNOWN)

    const other = await visitor()
    const otherGuest = await html(other, path)
    assert.equal(otherGuest.status, 404)
    assert.equal(otherGuest.page?.component, 'errors/not_found')
    assert.notProperty(otherGuest.page!.props, 'order')

    // A signed-in customer is not the guest: the order has no account.
    const account = await customer()
    const accountView = await html(account.client, path)
    assert.equal(accountView.status, unknown.status)
    assert.equal(accountView.page?.component, unknown.page?.component)
    assert.notProperty(accountView.page!.props, 'order')

    // The browser that placed it still reads it, and its own list is not shared with the others.
    assert.equal(await htmlStatus(s.client, path), 200)
    assert.equal(await htmlStatus(other, path), 404)
  })

  test('T-CHK-017 a replayed 201 in a new session lists the number: that session reads the page, and one that did not place it still does not', async ({
    assert,
  }) => {
    const s = await guestScenario()
    const idempotencyKey = key()
    const body = guestPlaceBody(TOTAL, s.cart.version)
    const first = await place(s.client, body, { key: idempotencyKey })
    assert.equal(first.status, 201, first.text)
    const number = first.body.data.number as string
    const path = pathOf(number)

    // A new session with the old cart cookie, as when the answer was lost and the browser's session ended.
    const fresh = await visitor()
    assert.equal(await htmlStatus(fresh, path), 404)
    const replay = await place(fresh, body, { key: idempotencyKey, token: s.token })
    assert.equal(replay.status, 201, replay.text)
    assert.equal(replay.headers.get('idempotency-replayed'), 'true')
    assert.deepEqual(replay.body, first.body)

    const view = await html(fresh, path)
    assert.equal(view.status, 200)
    assert.equal(view.page?.component, 'storefront/checkout_complete')
    assert.equal(orderOf(view.page).number, number)
    // Only the sessions that were answered a 201 for it.
    assert.equal(await htmlStatus(await visitor(), path), 404)
    assert.equal(await htmlStatus(s.client, path), 200)
  })

  test('T-CHK-017 the guest who signs in no longer reads the order: an account does not own a guest order, and sign-in forgot the list', async ({
    assert,
  }) => {
    const s = await guestScenario()
    const placed = await placeAsGuest(s)
    const path = pathOf(placed.number)
    assert.equal(await htmlStatus(s.client, path), 200)

    const user = await UserFactory.create()
    signIns.push({ email: user.email, ip: s.client.ip })
    const login = await postJson(s.client, LOG_IN_PATH, {
      email: user.email,
      password: FACTORY_PASSWORD,
    })
    assert.equal(login.status, 200, login.text)

    const unknown = await html(s.client, UNKNOWN)
    const view = await html(s.client, path)
    assert.equal(view.status, 404)
    assert.equal(view.page?.component, 'errors/not_found')
    assert.equal(view.status, unknown.status)
    assert.notProperty(view.page!.props, 'order')
    // Sign-in started a session without the list (startSession forgets every key of SESSION_KEYS).
    const sessions = await db.from('sessions').where('user_id', user.id)
    assert.lengthOf(sessions, 1)
    assert.include(String(sessions[0].data), 'auth_web')
    assert.notInclude(String(sessions[0].data), 'guest_orders')
  })

  test('T-CHK-017 a guest read matches only an order with no account, whatever number it is given', async ({
    assert,
  }) => {
    const s = await userScenario()
    const placed = await placeAsUser(s)
    assert.isNull(await orderConfirmation(placed.number, { customerUserId: null }))
    assert.isNotNull(await orderConfirmation(placed.number, { customerUserId: s.user.id }))
  })

  test('T-CHK-017 the confirmation deadline shows only while the shop has not answered and it is ahead; a cancelled package shows no cash to pay', async ({
    assert,
  }) => {
    const s = await userScenario()
    const placed = await placeAsUser(s)
    const path = pathOf(placed.number)
    const order = await db.from('orders').where('number', placed.number).firstOrFail()
    const shopOrders = () => db.from('shop_orders').where('order_id', order.id)
    const first = async () => {
      const view = await visit(s.client, path)
      assert.equal(view.status, 200)
      return orderOf(view.page).shop_orders[0]
    }

    // The deadline has passed while the shop has not answered: no promise is shown.
    await shopOrders().update({ acceptance_due_at: new Date(Date.now() - 60_000) })
    const overdue = await first()
    assert.isNull(overdue.confirm_by)

    // The shop accepted: no deadline, the cash is still due.
    await shopOrders().update({
      status: 'accepted',
      accepted_at: new Date(),
      acceptance_due_at: new Date(Date.now() + 3_600_000),
    })
    const accepted = await first()
    assert.isNull(accepted.confirm_by)
    assert.isFalse(accepted.cancelled)
    assert.deepEqual(accepted.cod_amount, npr(TOTAL))

    // Cancelled: no cash, no deadline, and the page says so; the total is not "to pay in cash".
    await shopOrders().update({
      status: 'cancelled',
      cancel_reason: 'customer_cancelled',
      cancelled_at: new Date(),
      accepted_at: null,
      acceptance_due_at: null,
    })
    const cancelled = await first()
    assert.isTrue(cancelled.cancelled)
    assert.isNull(cancelled.cod_amount)
    assert.isNull(cancelled.confirm_by)
    const view = await html(s.client, path)
    assert.include(view.markup, 'This package was cancelled')
    assert.notInclude(view.markup, 'Total to pay in cash')
    assert.notInclude(view.markup, 'in cash when this package arrives')
    assert.notInclude(view.markup, 'Estimated delivery')
  })

  test('T-CHK-017 the page asks for cash and gives the estimate only while the parcel may still arrive', async ({
    assert,
  }) => {
    const s = await userScenario()
    const placed = await placeAsUser(s)
    const path = pathOf(placed.number)
    const order = await db.from('orders').where('number', placed.number).firstOrFail()
    const shopOrder = await db.from('shop_orders').where('order_id', order.id).firstOrFail()
    await db
      .from('shop_orders')
      .where('id', shopOrder.id)
      .update({ status: 'accepted', accepted_at: new Date() })
    const [parcel] = await db
      .table('shipments')
      .insert({
        shop_order_id: shopOrder.id,
        shop_id: shopOrder.shop_id,
        status: 'shipped',
        courier_name: 'Pathao',
        shipped_at: new Date(Date.now() - 3_600_000),
        attempt_count: 1,
      })
      .returning('id')
    const shown = async () => {
      const view = await visit(s.client, path)
      const { cod_amount: cash, arriving } = orderOf(view.page).shop_orders[0]
      return { cash, arriving }
    }
    assert.deepEqual(await shown(), { cash: npr(TOTAL), arriving: true })

    // Handed over, the shop has not recorded the cash yet: the customer has paid the courier.
    await db
      .from('shipments')
      .where('id', parcel.id)
      .update({
        status: 'delivered',
        delivered_at: new Date(),
        return_window_ends_at: new Date(Date.now() + 7 * 86_400_000 + 60_000),
      })
    assert.deepEqual(await shown(), { cash: null, arriving: false })
    const { markup } = await html(s.client, path)
    assert.notInclude(markup, 'Total to pay in cash')
    assert.notInclude(markup, 'in cash when this package arrives')
    assert.notInclude(markup, 'Estimated delivery')

    // The cash recorded before the delivery is: nothing is left to pay, and it still arrives.
    await db
      .from('shipments')
      .where('id', parcel.id)
      .update({ status: 'shipped', delivered_at: null, return_window_ends_at: null })
    await db.from('payments').where('shop_order_id', shopOrder.id).update({
      status: 'collected',
      captured_minor: TOTAL,
      captured_at: new Date(),
    })
    assert.deepEqual(await shown(), { cash: null, arriving: true })
  })
})
