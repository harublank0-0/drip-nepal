import { randomInt } from 'node:crypto'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { appUrl } from '#config/storefront'
import { resetDeliveryFeeCache } from '#modules/logistics/delivery_fee'
import { clientNetwork } from '#modules/platform/rate_limits'
import { resetChatEnabledCache, resetCheckoutStatusCache } from '#modules/platform/settings'
import { normalizeOrderNumber } from '#shared/constants/orders'
import { formatNPR } from '#shared/format/money'
import {
  PHONE,
  PHONE_E164,
  PLACED_TOTAL,
  call,
  customer,
  forgetMade,
  placedAccountOrder,
  placedGuestOrder,
  visitor,
} from '#tests/support/checkout'
import { forgetKeys, type Guest } from '#tests/support/identity'
import { cacheControl, html, visit, type Page } from '#tests/support/inertia_pages'
import { useJobBoss } from '#tests/support/jobs'
import { deliver } from '#tests/support/completion'
import { chatSwitchedOn } from '#tests/support/live'
import { insertCourierAccount, insertPickupAddress, insertStaff } from '#tests/support/schema_rows'
import { setShopStatus } from '#tests/support/shops'

/*
 * The order-tracking pages, `/track` and `/track/{orderNumber}` (docs/08 §2.2
 * `storefront/track` and `storefront/track_order`; 02 J-07 steps 1 and 2,
 * AC-J07-06; 01 §4.7; 07 §4.6; R1-S part 5a). Orders are placed through the real
 * `placeOrder` (`placedGuestOrder`, `placedAccountOrder`: the tee shop's standard
 * cart, 399700 to pay, one shop order), by a guest and by a signed-in customer,
 * each on a client network of its own. Shipments and timeline events are inserted
 * as the fulfilment parts will write them. The lookup's own rules are
 * tests/functional/orders/order_lookup.spec.ts; the `order` prop member by member is
 * tests/unit/orders/tracked_order_transformer.spec.ts.
 *
 * - T-ORD-013 (the tracking page), the form: `/track` answers 200 as
 *   `storefront/track` to a guest and to a signed-in customer, as server HTML and as
 *   an Inertia visit, with `X-Robots-Tag: noindex` and the robots tag, never stored
 *   (`no-store`), its canonical URL in `seo`, and its labelled fields in the markup,
 *   the order number's with `autocapitalize="characters"`, `autocomplete="off"` and
 *   `spellcheck="false"`. There `order_number` is null and there is no sign-in line.
 * - T-ORD-013, who reads `/track/{number}` (T-SEC-002, the guest tracking case): the
 *   guest browser that placed the order, another guest browser after a successful
 *   lookup with the number and `PHONE`, and the order's account read it, never
 *   stored and `noindex`; another signed-in customer, a signed-in customer on a guest
 *   order or an unknown number, and a malformed number get the same 404 page; a guest
 *   browser that neither placed nor looked the number up gets the lookup form. None
 *   of these has `order` in its props.
 * - T-ORD-013, a guest browser that may not read the number (T-SEC-002): a guest's
 *   order, an account's order and an unknown number give the same status, component,
 *   headers, props and markup but for the number asked for, with nothing of an order.
 *   The number fills the form's field in the server HTML, and the sign-in line links
 *   `/login` with that page as `return_to`.
 * - T-ORD-013 and T-UI-072, chat (chat part C3): beside `order` the page says by slug whether each
 *   package's shop takes chats (`shops_active`), and each package its `shop_slug`, to the order's
 *   account and to a guest alike, never the shop's status; the markup has one Chat button for
 *   each active package while chat is on, none while it is off or the shop is not active, and the
 *   order-complete page, which shares the package block, has none.
 * - T-ORD-013, no personal data (T-SEC-002): neither the props nor the markup of the
 *   guest's page hold the name, the email, the area, the street or the mobile number
 *   (in any of its forms) given at checkout, while the order number, the shop and
 *   the district are there.
 * - T-ORD-013, the shipment (AC-J07-06): before the shop ships, no shipment and the
 *   line that tracking comes later; then the live shipment's stage, courier,
 *   tracking number and link, which opens in a new tab with `noopener`; a cancelled
 *   courier booking of the same shop order, newer than the live one, is not the one
 *   shown, and none of its details reach the page. A shop order the shop rejected
 *   says nothing about tracking, with no shipment and with a live manual shipment
 *   still at `preparing` (`packed`): neither "The shop will add tracking when it
 *   ships." nor "The shop is getting this package ready.".
 * - T-ORD-013, the timeline: a `customer` event is in `events`, oldest first, after
 *   the `order.placed` of `placeOrder`; an `internal` note and the `shop` event that
 *   `placeOrder` writes are in neither the props nor the markup.
 *
 * The limiter store commits on its own connection, so each test deletes the keys
 * it made (docs/10 §3.3): the networks' through `forgetMade`, the looked-up
 * numbers' here.
 */

const LOOKUP = '/api/v1/orders/lookup'
const FORM = '/track'
const pathOf = (number: string) => `/track/${number}`
const signInPathOf = (number: string) => `/login?return_to=${encodeURIComponent(pathOf(number))}`

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
// A well-formed number that no order has (32^7 of them; a placed order's number is drawn the same way).
const unknownNumber = () =>
  `DN-${Array.from({ length: 7 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('')}`

// What `placedGuestOrder` gives `placeOrder` (`guestPlaceBody`, tests/support/checkout.ts).
const GUEST_NAME = 'Sita Shrestha'
const GUEST_EMAIL = 'sita@example.com'
const AREA = 'Thamel'
const STREET = 'Near the Garden of Dreams'
// The guest's mobile number in every form a page could print it.
const PHONE_FORMS = [
  PHONE,
  PHONE_E164,
  '9779841234567',
  '09841234567',
  '984-123-4567',
  '984 123 4567',
  '984-1234567',
  '984 1234567',
]

// The live shipment of the shipment test, and the cancelled courier booking beside it.
const LIVE = {
  courier: 'Nepal Can Move',
  trackingNumber: 'NCM4815162342',
  trackingUrl: 'https://courier.example/track/NCM4815162342',
}
const CANCELLED = {
  courier: 'Test Courier',
  trackingNumber: 'TC0000000042',
  trackingUrl: 'https://courier.example/test-courier/TC0000000042',
}

// The text of the internal note of the timeline test, which no customer may read.
const NOTE = 'Asked the shop to pack the white tee with care'

type ShipmentProps = {
  stage: string
  courier_name: string | null
  tracking_number: string | null
  tracking_url: string | null
  shipped_at: string | null
  delivered_at: string | null
}
type ShopOrderProps = {
  number: string
  shop_slug: string
  status: string
  cod_amount: { amount_minor: number; currency: string } | null
  shipment: ShipmentProps | null
}
type EventProps = { type: string; at: string; shop_order_number: string | null }
type OrderProps = {
  number: string
  district_name: string | null
  shop_orders: ShopOrderProps[]
  events: EventProps[]
}

const orderOf = (page: Page | null) => page!.props.order as OrderProps

// The numbers a test looked up, and from which networks, whose per-number limiter keys it deletes.
const looked = new Set<string>()
const lookedFrom = new Map<string, [string, string]>()
function lookup(client: Guest, orderNumber: string, phone = PHONE) {
  const number = normalizeOrderNumber(orderNumber)
  const network = clientNetwork(client.ip)
  looked.add(number)
  lookedFrom.set(`${number} ${network}`, [number, network])
  return call(client, 'POST', LOOKUP, { order_number: orderNumber, phone })
}

// The status of the page `path` as a first visit gets it.
async function pageStatus(client: Guest, path: string) {
  const page = await html(client, path)
  return page.status
}

// The headers that differ from one request to the next, whatever it asked for.
const VOLATILE_HEADERS = new Set(['date', 'set-cookie', 'x-request-id', 'content-length', 'etag'])

// The headers two answers must agree on, with the CSP nonce of the request taken out, and the names
// of the cookies they set.
const steadyHeaders = (response: { headers: Headers }) => [
  ...[...response.headers]
    .filter(([name]) => !VOLATILE_HEADERS.has(name))
    .map(([name, value]) => [name, value.replaceAll(/'nonce-[^']*'/g, "'nonce'")]),
  ...response.headers
    .getSetCookie()
    .map((cookie) => ['set-cookie', cookie.slice(0, cookie.indexOf('='))])
    .sort(([, a], [, b]) => a.localeCompare(b)),
]

// A page's props but for the number the visitor asked for and the request's own ID.
function propsBesideNumber(page: Page | null) {
  const varying = new Set(['order_number', 'request_id'])
  return Object.fromEntries(Object.entries(page!.props).filter(([name]) => !varying.has(name)))
}

// The order's one shop order, as the database has it.
async function shopOrderOf(orderNumber: string) {
  const order = await db.from('orders').where('number', orderNumber).firstOrFail()
  const row = await db.from('shop_orders').where('order_id', order.id).firstOrFail()
  return {
    orderId: order.id as string,
    id: row.id as string,
    shopId: row.shop_id as string,
    number: row.number as string,
  }
}

// The district the tests deliver to (Kathmandu, 306), as the snapshot names it.
async function kathmandu() {
  const district = await db.from('districts').where('code', '306').firstOrFail()
  return district.name_en as string
}

test.group('T-ORD-013 the tracking page', (group) => {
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
    for (const number of looked) await forgetKeys('order_lookup_number', number)
    for (const [number, network] of lookedFrom.values()) {
      await forgetKeys('order_lookup_number_ip', number, network)
    }
    looked.clear()
    lookedFrom.clear()
  })

  test('T-ORD-013 /track is the lookup form for a guest and for a signed-in customer, as server HTML and as an Inertia visit: noindex, never stored, its canonical URL and its labelled fields', async ({
    assert,
  }) => {
    const stranger = await visitor()
    const signedIn = await customer()
    const clients: [string, Guest][] = [
      ['a guest', stranger],
      ['a signed-in customer', signedIn.client],
    ]
    for (const [label, client] of clients) {
      const view = await html(client, FORM)
      assert.equal(view.status, 200, label)
      assert.equal(view.page?.component, 'storefront/track', label)
      assert.deepEqual(view.page?.props.seo, { canonical: `${appUrl}${FORM}` }, label)
      assert.include(cacheControl(view), 'no-store', label)
      assert.equal(view.headers.get('x-robots-tag'), 'noindex', label)
      assert.include(view.markup, 'name="robots" content="noindex"', label)
      assert.include(view.markup, `<link rel="canonical" href="${appUrl}${FORM}"`, label)
      assert.isNull(view.page?.props.order_number, label)
      assert.notInclude(view.markup, 'Ordered with an account?', label)
      assert.notInclude(view.markup, '/login?return_to=%2Ftrack', label)
      // The form, rendered on the server: its heading, its two labelled fields and its button.
      assert.include(view.markup, 'Track your order', label)
      assert.match(view.markup, /<label[^>]*for="track-number"[^>]*>Order number<\/label>/, label)
      assert.match(view.markup, /<label[^>]*for="track-phone"[^>]*>Mobile number<\/label>/, label)
      assert.include(view.markup, 'Find my order', label)
      // The order number is typed as printed: capitals on a phone keyboard, no autofill, no spelling marks.
      // React's server markup keeps these names in camelCase (`autoComplete`); HTML reads them in any case.
      const numberInput = /<input\b[^>]*\bid="track-number"[^>]*>/.exec(view.markup)?.[0] ?? ''
      assert.isNotEmpty(numberInput, label)
      for (const attribute of [
        /\bautocapitalize="characters"/i,
        /\bautocomplete="off"/i,
        /\bspellcheck="false"/i,
      ]) {
        assert.match(numberInput, attribute, label)
      }
      assert.match(numberInput, /\bvalue=""/, label)

      const visited = await visit(client, FORM)
      assert.equal(visited.status, 200, label)
      assert.equal(visited.page.component, 'storefront/track', label)
      assert.deepEqual(visited.page.props.seo, { canonical: `${appUrl}${FORM}` }, label)
      assert.isNull(visited.page.props.order_number, label)
      assert.include(cacheControl(visited), 'no-store', label)
      assert.equal(visited.headers.get('x-robots-tag'), 'noindex', label)
    }
  })

  test('T-ORD-013 /track/{number} is read by the guest browser that placed the order, by a browser that looked it up and by the order account; another signed-in user gets the 404 page and another guest browser the lookup form [T-SEC-002]', async ({
    assert,
  }) => {
    const guestOrder = await placedGuestOrder()
    const accountOrder = await placedAccountOrder()
    const guestPath = pathOf(guestOrder.number)
    const accountPath = pathOf(accountOrder.number)
    const finder = await visitor()
    const stranger = await visitor()
    const other = await customer()

    // The browser that placed the guest order, from the list `placeOrder` gave its session.
    const placedView = await html(guestOrder.client, guestPath)
    assert.equal(placedView.status, 200)
    assert.equal(placedView.page?.component, 'storefront/track_order')
    assert.equal(orderOf(placedView.page).number, guestOrder.number)
    assert.deepEqual(placedView.page?.props.seo, { canonical: `${appUrl}${guestPath}` })
    assert.include(cacheControl(placedView), 'no-store')
    assert.equal(placedView.headers.get('x-robots-tag'), 'noindex')
    assert.include(placedView.markup, 'name="robots" content="noindex"')
    assert.include(placedView.markup, `Order ${guestOrder.number}`)

    // Another guest browser: nothing before the lookup, the page after it, as a first visit and as a client-side one.
    const beforeLookup = await html(finder, guestPath)
    assert.equal(beforeLookup.status, 200)
    assert.equal(beforeLookup.page?.component, 'storefront/track')
    assert.notProperty(beforeLookup.page!.props, 'order')
    const found = await lookup(finder, guestOrder.number)
    assert.equal(found.status, 200, found.text)
    const foundView = await html(finder, guestPath)
    assert.equal(foundView.status, 200)
    assert.equal(foundView.page?.component, 'storefront/track_order')
    assert.equal(orderOf(foundView.page).number, guestOrder.number)
    const foundVisit = await visit(finder, guestPath)
    assert.equal(foundVisit.status, 200)
    assert.equal(foundVisit.page.component, 'storefront/track_order')
    assert.include(cacheControl(foundVisit), 'no-store')
    assert.equal(foundVisit.headers.get('x-robots-tag'), 'noindex')

    // The order account, signed in.
    const accountView = await html(accountOrder.client, accountPath)
    assert.equal(accountView.status, 200)
    assert.equal(accountView.page?.component, 'storefront/track_order')
    assert.equal(orderOf(accountView.page).number, accountOrder.number)
    assert.deepEqual(accountView.page?.props.seo, { canonical: `${appUrl}${accountPath}` })
    assert.include(cacheControl(accountView), 'no-store')
    assert.equal(accountView.headers.get('x-robots-tag'), 'noindex')
    const accountVisit = await visit(accountOrder.client, accountPath)
    assert.equal(accountVisit.status, 200)
    assert.equal(accountVisit.page.component, 'storefront/track_order')

    // The 404 page, as a signed-in customer gets it for an unknown number.
    const unknown = await html(other.client, pathOf(unknownNumber()))
    assert.equal(unknown.status, 404)
    assert.equal(unknown.page?.component, 'errors/not_found')
    assert.notProperty(unknown.page!.props, 'order')

    const signedInMisses: [string, Guest, string][] = [
      ['another signed-in customer on the account order', other.client, accountPath],
      ['a signed-in customer on a guest order', other.client, guestPath],
      ['an unknown number, for the order account', accountOrder.client, pathOf(unknownNumber())],
      ['a letter outside the alphabet (I, L, O, U)', accountOrder.client, '/track/DN-ILOU123'],
      ['lowercase letters', accountOrder.client, accountPath.toLowerCase()],
      ['a number too short', accountOrder.client, '/track/DN-ABC'],
      ['a number too long', accountOrder.client, `${accountPath}A`],
      ['a package number', accountOrder.client, `${accountPath}-1`],
      // The router's own 404: a guest gets it too, not the form.
      ['a malformed number, for a guest', stranger, '/track/DN-ABC'],
    ]
    for (const [label, client, missPath] of signedInMisses) {
      const view = await html(client, missPath)
      assert.equal(view.status, unknown.status, label)
      assert.equal(view.page?.component, unknown.page?.component, label)
      assert.notProperty(view.page!.props, 'order', label)
    }
    const guestMisses: [string, Guest, string][] = [
      ['a browser that neither placed nor looked up the guest order', stranger, guestPath],
      ['a guest browser on an account order', stranger, accountPath],
      ['a guest browser that looked up another order', finder, accountPath],
    ]
    for (const [label, client, missPath] of guestMisses) {
      const view = await html(client, missPath)
      assert.equal(view.status, 200, label)
      assert.equal(view.page?.component, 'storefront/track', label)
      assert.notProperty(view.page!.props, 'order', label)
    }
    // An Inertia visit gets the same answers.
    const signedInVisit = await visit(other.client, guestPath)
    assert.equal(signedInVisit.status, 404)
    assert.equal(signedInVisit.page.component, 'errors/not_found')
    assert.notProperty(signedInVisit.page.props, 'order')
    const strangerVisit = await visit(stranger, guestPath)
    assert.equal(strangerVisit.status, 200)
    assert.equal(strangerVisit.page.component, 'storefront/track')
    assert.notProperty(strangerVisit.page.props, 'order')

    // The readers still read their orders.
    assert.equal(await pageStatus(guestOrder.client, guestPath), 200)
    assert.equal(await pageStatus(finder, guestPath), 200)
    assert.equal(await pageStatus(accountOrder.client, accountPath), 200)
  })

  test('T-ORD-013 a guest browser that may not read a number gets the lookup form with it filled in, the same for a guest order, an account order and a number that is no order [T-SEC-002]', async ({
    assert,
  }) => {
    const guestOrder = await placedGuestOrder()
    const accountOrder = await placedAccountOrder()
    const stranger = await visitor()
    // The first request gives the browser its cookies, so the ones compared are alike.
    await html(stranger, FORM)

    const numbers: [string, string][] = [
      ['an unknown number', unknownNumber()],
      ['a guest order', guestOrder.number],
      ['an account order', accountOrder.number],
    ]
    const answers = []
    for (const [label, number] of numbers) {
      const view = await html(stranger, pathOf(number))
      const visited = await visit(stranger, pathOf(number))
      assert.equal(view.status, 200, label)
      assert.equal(visited.status, 200, label)
      assert.equal(view.page?.component, 'storefront/track', label)
      assert.equal(visited.page.component, 'storefront/track', label)
      assert.equal(view.page?.props.order_number, number, label)
      assert.equal(visited.page.props.order_number, number, label)
      assert.equal(view.page?.props.link_expired, false, label)
      assert.deepEqual(view.page?.props.seo, { canonical: `${appUrl}${FORM}` }, label)
      assert.notProperty(view.page!.props, 'order', label)
      assert.notProperty(visited.page.props, 'order', label)
      assert.include(cacheControl(view), 'private', label)
      assert.include(cacheControl(view), 'no-store', label)
      assert.equal(view.headers.get('x-robots-tag'), 'noindex', label)
      assert.include(view.markup, 'name="robots" content="noindex"', label)

      // In the server's HTML: the number as the field's value, and the way to sign in and come back.
      const numberInput = /<input\b[^>]*\bid="track-number"[^>]*>/.exec(view.markup)?.[0] ?? ''
      assert.include(numberInput, `value="${number}"`, label)
      assert.include(view.markup, 'Ordered with an account?', label)
      const link = /<a\b[^>]*>Sign in to see your order<\/a>/.exec(view.markup)?.[0] ?? ''
      assert.include(link, `href="${signInPathOf(number)}"`, label)

      // Nothing of either order. The number itself is the visitor's, from the address.
      const printed = [view.markup, JSON.stringify(view.page?.props)]
      printed.push(JSON.stringify(visited.page.props))
      for (const detail of [
        guestOrder.w.shop.name,
        accountOrder.w.shop.name,
        `${number}-1`,
        GUEST_NAME,
        GUEST_EMAIL,
        AREA,
        STREET,
        ...PHONE_FORMS,
      ]) {
        for (const text of printed) assert.notInclude(text, detail, label)
      }

      const alike = (text: string) =>
        text.replaceAll(number, 'NUMBER').replaceAll(/nonce="[^"]*"/g, 'nonce=""')
      answers.push({
        label,
        headers: steadyHeaders(view),
        visitHeaders: steadyHeaders(visited),
        props: propsBesideNumber(view.page),
        visitProps: propsBesideNumber(visited.page),
        markup: alike(view.markup),
      })
    }

    const [unknown, ...orders] = answers
    for (const { label, ...answer } of orders) {
      assert.deepEqual(answer.headers, unknown.headers, label)
      assert.deepEqual(answer.visitHeaders, unknown.visitHeaders, label)
      assert.deepEqual(answer.props, unknown.props, label)
      assert.deepEqual(answer.visitProps, unknown.visitProps, label)
      assert.equal(answer.markup, unknown.markup, label)
    }
  })

  test('T-ORD-013 the tracking page holds no personal data: neither its props nor its markup has the name, email, area, street or mobile number given at checkout [T-SEC-002]', async ({
    assert,
  }) => {
    const placed = await placedGuestOrder()
    const path = pathOf(placed.number)
    const district = await kathmandu()

    const view = await html(placed.client, path)
    assert.equal(view.status, 200)
    assert.equal(view.page?.component, 'storefront/track_order')
    const visited = await visit(placed.client, path)
    assert.equal(visited.status, 200)

    // The page shows the order: its number, the shop and the district, the one part of the address it has.
    assert.equal(orderOf(view.page).district_name, district)
    for (const shown of [placed.number, placed.w.shop.name, district]) {
      assert.include(view.markup, shown)
    }

    const printed = [JSON.stringify(view.page?.props), JSON.stringify(visited.page.props)]
    for (const personal of [GUEST_NAME, GUEST_EMAIL, AREA, STREET, ...PHONE_FORMS]) {
      for (const props of printed) assert.notInclude(props, personal)
      assert.notInclude(view.markup, personal)
    }
  })

  test("T-ORD-013 a shop order's live shipment shows its stage, courier, tracking number and a link that opens in a new tab; a cancelled courier booking is not the one shown [AC-J07-06]", async ({
    assert,
  }) => {
    const placed = await placedGuestOrder()
    const path = pathOf(placed.number)
    const shopOrder = await shopOrderOf(placed.number)

    // Before the shop ships: no shipment, and the page says tracking comes later.
    const before = await html(placed.client, path)
    assert.equal(before.status, 200)
    assert.isNull(orderOf(before.page).shop_orders[0].shipment)
    assert.include(before.markup, 'The shop will add tracking when it ships.')
    assert.notInclude(before.markup, 'Track with')

    // The shop accepted the order and handed the parcel to Nepal Can Move (the manual path).
    await db
      .from('shop_orders')
      .where('id', shopOrder.id)
      .update({
        status: 'accepted',
        accepted_at: new Date(),
        acceptance_due_at: new Date(Date.now() + 3_600_000),
      })
    const shippedAt = new Date()
    await db.table('shipments').insert({
      shop_order_id: shopOrder.id,
      shop_id: shopOrder.shopId,
      status: 'shipped',
      courier_name: LIVE.courier,
      tracking_number: LIVE.trackingNumber,
      tracking_url: LIVE.trackingUrl,
      shipped_at: shippedAt,
      attempt_count: 1,
      created_at: shippedAt,
      updated_at: shippedAt,
    })
    // A courier booking of the same shop order that was cancelled before pickup. `shipments_path_check`
    // allows `cancelled` on the courier path only, so it has an account, a pickup address, a reference
    // and a COD amount. It is newer than the live row, so only the status keeps it off the page.
    const accountId = await insertCourierAccount(shopOrder.shopId)
    const addressId = await insertPickupAddress(shopOrder.shopId)
    const cancelledAt = new Date(shippedAt.getTime() + 60_000)
    await db.table('shipments').insert({
      shop_order_id: shopOrder.id,
      shop_id: shopOrder.shopId,
      status: 'cancelled',
      logistics_account_id: accountId,
      pickup_address_id: addressId,
      merchant_reference: `${shopOrder.number}-S1`,
      cod_amount_minor: PLACED_TOTAL,
      courier_name: CANCELLED.courier,
      tracking_number: CANCELLED.trackingNumber,
      tracking_url: CANCELLED.trackingUrl,
      cancelled_at: cancelledAt,
      created_at: cancelledAt,
      updated_at: cancelledAt,
    })

    const view = await html(placed.client, path)
    assert.equal(view.status, 200)
    const [first] = orderOf(view.page).shop_orders
    assert.equal(first.number, shopOrder.number)
    assert.equal(first.status, 'accepted')
    assert.deepEqual(first.shipment, {
      stage: 'shipped',
      courier_name: LIVE.courier,
      tracking_number: LIVE.trackingNumber,
      tracking_url: LIVE.trackingUrl,
      shipped_at: shippedAt.toISOString(),
      delivered_at: null,
    })

    for (const shown of [
      'Confirmed by the shop',
      'On its way',
      `Courier: ${LIVE.courier}`,
      `Tracking number: ${LIVE.trackingNumber}`,
    ]) {
      assert.include(view.markup, shown)
    }
    assert.notInclude(view.markup, 'The shop will add tracking when it ships.')
    // The link to the courier's own tracking: the vendor's https link, in a new tab, without an opener.
    const link = /<a\b[^>]*>Track with Nepal Can Move/.exec(view.markup)?.[0] ?? ''
    assert.isNotEmpty(link, 'the "Track with Nepal Can Move" link')
    assert.include(link, `href="${LIVE.trackingUrl}"`)
    assert.include(link, 'target="_blank"')
    assert.match(link, /rel="[^"]*\bnoopener\b[^"]*"/)

    // Nothing of the cancelled booking reaches the page.
    const props = JSON.stringify(view.page?.props)
    for (const detail of [CANCELLED.courier, CANCELLED.trackingNumber, CANCELLED.trackingUrl]) {
      assert.notInclude(props, detail)
      assert.notInclude(view.markup, detail)
    }
  })

  test('T-ORD-013 a delivered package no longer asks for its cash or says when it comes, though the shop has not recorded the cash', async ({
    assert,
  }) => {
    const placed = await placedGuestOrder()
    const path = pathOf(placed.number)
    const shopOrder = await shopOrderOf(placed.number)
    const asking = [
      `Pay ${formatNPR(PLACED_TOTAL)} in cash when this package arrives.`,
      'Total to pay in cash',
      'Estimated delivery',
    ]
    const before = await html(placed.client, path)
    for (const line of asking) assert.include(before.markup, line)

    await db
      .from('shop_orders')
      .where('id', shopOrder.id)
      .update({
        status: 'accepted',
        accepted_at: new Date(),
        acceptance_due_at: new Date(Date.now() + 3_600_000),
      })
    const [parcel]: { id: string }[] = await db
      .table('shipments')
      .insert({ shop_order_id: shopOrder.id, shop_id: shopOrder.shopId, status: 'packed' })
      .returning('id')
    await deliver(parcel.id, `now() + interval '7 days'`)
    const payment = await db.from('payments').where('shop_order_id', shopOrder.id).firstOrFail()
    assert.equal(payment.status, 'awaiting_collection')

    const after = await html(placed.client, path)
    const [shown] = orderOf(after.page).shop_orders
    assert.equal(shown.shipment?.stage, 'delivered')
    assert.isNull(shown.cod_amount)
    for (const line of asking) assert.notInclude(after.markup, line)
    assert.include(after.markup, 'Total')
  })

  test('T-ORD-013 a shop order the shop rejected says nothing about tracking, with no shipment and with a manual shipment still being prepared [AC-J07-06]', async ({
    assert,
  }) => {
    const placed = await placedGuestOrder()
    const path = pathOf(placed.number)
    const shopOrder = await shopOrderOf(placed.number)
    const assertNoTrackingLine = (markup: string, label: string) => {
      assert.notInclude(markup, 'The shop will add tracking when it ships.', label)
      assert.notInclude(markup, 'The shop is getting this package ready.', label)
    }

    // The shop rejected the order: `shop_orders_rejected_check` wants the reason and the time with the
    // status, and `shop_orders_acceptance_due_check` keeps the deadline of an order that awaited the shop.
    await db
      .from('shop_orders')
      .where('id', shopOrder.id)
      .update({
        status: 'rejected',
        rejection_reason: 'out_of_stock',
        rejected_at: new Date(),
        acceptance_due_at: new Date(Date.now() + 3_600_000),
      })
    const bare = await html(placed.client, path)
    assert.equal(bare.status, 200)
    const [bareShopOrder] = orderOf(bare.page).shop_orders
    assert.equal(bareShopOrder.status, 'rejected')
    assert.isNull(bareShopOrder.shipment)
    assert.include(bare.markup, 'The shop could not fill this package')
    assertNoTrackingLine(bare.markup, 'no shipment')

    // A manual shipment the shop had packed before it rejected: live, and still at `preparing`.
    const packedAt = new Date()
    await db.table('shipments').insert({
      shop_order_id: shopOrder.id,
      shop_id: shopOrder.shopId,
      status: 'packed',
      created_at: packedAt,
      updated_at: packedAt,
    })
    const packed = await html(placed.client, path)
    assert.equal(packed.status, 200)
    const [packedShopOrder] = orderOf(packed.page).shop_orders
    assert.equal(packedShopOrder.status, 'rejected')
    assert.equal(packedShopOrder.shipment?.stage, 'preparing')
    assert.include(packed.markup, 'The shop could not fill this package')
    assertNoTrackingLine(packed.markup, 'a packed shipment')
  })

  test('T-ORD-013 the timeline shows the customer events, oldest first; an internal note and the shop event placeOrder writes are in neither the props nor the markup', async ({
    assert,
  }) => {
    const placed = await placedGuestOrder()
    const path = pathOf(placed.number)
    const shopOrder = await shopOrderOf(placed.number)

    // `placeOrder` wrote `order.placed` for the customer and `shop_order.placed` for the shop.
    const placedEvent = await db
      .from('order_events')
      .where({ order_id: shopOrder.orderId, type: 'order.placed' })
      .firstOrFail()
    assert.equal(placedEvent.visibility, 'customer')
    const shopEvent = await db
      .from('order_events')
      .where({ order_id: shopOrder.orderId, visibility: 'shop' })
      .firstOrFail()
    assert.equal(shopEvent.type, 'shop_order.placed')

    // now() is constant inside the test transaction, so each row is given its own time, a minute apart.
    const placedAt = new Date(placedEvent.created_at)
    const noteAt = new Date(placedAt.getTime() + 60_000)
    const acceptedAt = new Date(placedAt.getTime() + 120_000)
    const staffId = await insertStaff('support_agent')
    await db.table('order_events').insert([
      {
        order_id: shopOrder.orderId,
        shop_order_id: null,
        type: 'order.note',
        visibility: 'internal',
        data: JSON.stringify({ text: NOTE }),
        actor_type: 'platform_staff',
        actor_user_id: staffId,
        created_at: noteAt,
      },
      {
        order_id: shopOrder.orderId,
        shop_order_id: shopOrder.id,
        type: 'shop_order.accepted',
        visibility: 'customer',
        data: JSON.stringify({ from: 'awaiting_acceptance', to: 'accepted' }),
        actor_type: 'shop_member',
        actor_user_id: placed.w.shop.ownerId,
        created_at: acceptedAt,
      },
    ])

    const expected = [
      { type: 'order.placed', at: placedAt.toISOString(), shop_order_number: null },
      {
        type: 'shop_order.accepted',
        at: acceptedAt.toISOString(),
        shop_order_number: shopOrder.number,
      },
    ]
    const visited = await visit(placed.client, path)
    assert.equal(visited.status, 200)
    assert.deepEqual(orderOf(visited.page).events, expected)

    const view = await html(placed.client, path)
    assert.equal(view.status, 200)
    assert.deepEqual(orderOf(view.page).events, expected)
    for (const shown of [
      'What has happened so far',
      'Order placed',
      'The shop confirmed the order',
    ]) {
      assert.include(view.markup, shown)
    }
    // A type with no label of its own reads "The order was updated": neither the note nor the shop event shows so.
    assert.notInclude(view.markup, 'The order was updated')
    const props = JSON.stringify(view.page?.props)
    for (const hidden of [NOTE, 'order.note', 'shop_order.placed']) {
      assert.notInclude(props, hidden)
      assert.notInclude(view.markup, hidden)
    }
  })

  test('T-ORD-013 /track/{number} says by slug whether each package’s shop takes chats beside `order`, and each package its shop_slug, never the shop’s status; the page has one Chat button for each active package, to a guest and to the account, none while chat is off, and the order-complete page has none (T-UI-072)', async ({
    assert,
  }) => {
    const guestOrder = await placedGuestOrder()
    const accountOrder = await placedAccountOrder()
    // What a customer may not learn (07 §4.4): looked for in the whole of `order`, with its shop's
    // slug, name and social links, and in `shops_active`, the page's own props.
    const WORDS = /suspended|closed|pending_review|rejected/
    // A line's `rejected_quantity` counts units, not a shop's status.
    const aboutShop = (page: Page) =>
      JSON.stringify([page.props.order, page.props.shops_active]).replaceAll(
        '"rejected_quantity"',
        ''
      )
    // The launcher's Chat button in the server HTML: the button's own text.
    const buttons = (markup: string) => markup.match(/>Chat<\/button>/g)?.length ?? 0
    const placedOrders = [
      { label: 'a guest', placed: guestOrder },
      { label: 'an account', placed: accountOrder },
    ]

    // Chat is off: the page still says the shop takes chats, and no button shows.
    resetChatEnabledCache()
    for (const { label, placed } of placedOrders) {
      const view = await html(placed.client, pathOf(placed.number))
      assert.equal(view.status, 200, label)
      assert.deepEqual(view.page?.props.shops_active, { [placed.w.shop.slug]: true }, label)
      assert.equal(buttons(view.markup), 0, `${label}: chat is off`)
    }

    const switchedOff = await chatSwitchedOn()
    try {
      for (const { label, placed } of placedOrders) {
        const path = pathOf(placed.number)
        const slug = placed.w.shop.slug
        const view = await html(placed.client, path)
        assert.equal(view.status, 200, label)
        assert.deepEqual(view.page?.props.shops_active, { [slug]: true }, label)
        assert.deepEqual(
          orderOf(view.page).shop_orders.map((entry) => entry.shop_slug),
          [slug],
          label
        )
        assert.equal(buttons(view.markup), 1, `${label}: one Chat button for the one package`)
        const visited = await visit(placed.client, path)
        assert.deepEqual(visited.page.props.shops_active, { [slug]: true }, `${label}, visited`)

        // The order-complete page shares the package block and has no Chat button, nor the prop.
        const complete = await html(placed.client, `/checkout/complete/${placed.number}`)
        assert.equal(complete.status, 200, label)
        assert.equal(buttons(complete.markup), 0, `${label}: the order-complete page`)
        assert.notProperty(complete.page!.props, 'shops_active')
        assert.notInclude(JSON.stringify(complete.page!.props), 'shop_slug')

        // A shop that is not active is `false` on the next read, whichever status it has, and the
        // page never says which; the button goes.
        for (const status of ['suspended', 'closed', 'pending_review', 'rejected'] as const) {
          await setShopStatus(placed.w.shop.shopId, status)
          const after = await html(placed.client, path)
          assert.deepEqual(after.page?.props.shops_active, { [slug]: false }, `${label} ${status}`)
          assert.equal(buttons(after.markup), 0, `${label} ${status}`)
          assert.notMatch(aboutShop(after.page!), WORDS, `${label} ${status}`)
        }
      }
    } finally {
      switchedOff()
    }

    // A browser that may not read the order gets the lookup form with nothing of the shop.
    const stranger = await visitor()
    const miss = await html(stranger, pathOf(guestOrder.number))
    assert.equal(miss.status, 200)
    assert.equal(miss.page?.component, 'storefront/track')
    assert.notProperty(miss.page!.props, 'shops_active')
  })
})
