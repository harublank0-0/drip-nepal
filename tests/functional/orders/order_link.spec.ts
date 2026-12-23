import { randomInt } from 'node:crypto'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { hmacKeys } from '#config/crypto'
import { appUrl } from '#config/storefront'
import { resetDeliveryFeeCache } from '#modules/logistics/delivery_fee'
import { orderLinkExpiry, signOrderLink } from '#modules/orders/domain/order_link'
import { resetCheckoutStatusCache } from '#modules/platform/settings'
import {
  customer,
  forgetMade,
  placedAccountOrder,
  placedGuestOrder,
  visitor,
} from '#tests/support/checkout'
import type { Guest } from '#tests/support/identity'
import { cacheControl, html } from '#tests/support/inertia_pages'
import { useJobBoss } from '#tests/support/jobs'

/*
 * The signed tracking link of a guest's order email, `/track/open/{token}` (01
 * §4.7; 07 §4.6; R1-S part 5b). Orders are placed through the real `placeOrder`
 * (`placedGuestOrder`, `placedAccountOrder`: the tee shop's standard cart), and
 * each link is signed as the email signs it (`signOrderLink` with the test key
 * `hmacKeys.orderLink`, expiring `orderLinkExpiry` after the order's
 * `placed_at`) unless a case says otherwise. Each reader is a fresh browser
 * (`visitor`) on a client network of its own, which neither placed nor looked up
 * the order. The token's own rules are tests/unit/orders/order_link.spec.ts; the
 * link in the email is tests/functional/notifications/order_emails.spec.ts.
 *
 * - T-ORD-014, the link opens the order (T-SEC-002): a fresh browser that opens
 *   a guest order's link gets a 302 to `/track/{number}`, `private, no-store`,
 *   `Referrer-Policy: no-referrer` and `noindex`, then reads that page, and only
 *   that page: `/checkout/complete/{number}` is still the 404 page. The same link
 *   opens the order in a second browser too.
 * - T-ORD-014, a link that does not open the order: an expired link, one whose
 *   signature was changed, one signed for a number that is no order, and one
 *   signed for an account's order each render the lookup form `storefront/track`
 *   with `link_expired: true` and the notice, never stored and sending no
 *   referrer, and give the browser nothing: `/track/{number}` is still the lookup
 *   form, not the order.
 * - T-ORD-014, a signed-in caller gets the 404 page for a valid link, and still
 *   cannot read the guest order (07 §4.6); a browser whose sign-in went stale is
 *   signed out and opens the link as a guest, with no sign-in redirect that could
 *   carry the token (07 §3.3 row 3, §3.8).
 * - T-ORD-014, a token of the wrong shape (a link a mail client mangled) shows the
 *   lookup form with the notice and the headers, and gives the browser nothing.
 *
 * The limiter store commits on its own connection, so each test deletes the keys
 * it made (docs/10 §3.3) through `forgetMade`.
 */

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
// A well-formed number that no order has (32^7 of them; a placed order's number is drawn the same way).
const unknownNumber = () =>
  `DN-${Array.from({ length: 7 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('')}`

const trackPath = (number: string) => `/track/${number}`
const linkPath = (token: string) => `/track/open/${token}`

const NOTICE =
  'This tracking link has expired or is not valid. Find your order with its number and mobile number.'

// A key that is not the test environment's `HMAC_KEY_ORDER_LINK`.
const OTHER_KEY = Buffer.alloc(32, 7)

// The two orders of a case: a guest's and an account's, by number.
type Orders = { guest: string; account: string }

// The link of the order `number` as its email signs it, or with the expiry given.
async function linkOf(number: string, expiresAt?: Date) {
  let expiry = expiresAt
  if (!expiry) {
    const order = await db.from('orders').where('number', number).firstOrFail()
    expiry = orderLinkExpiry(order.placed_at as Date)
  }
  return linkPath(signOrderLink(hmacKeys.orderLink.release(), number, expiry))
}

// `path` as a link in an email opens it: a first visit, redirects not followed.
function open(client: Guest, path: string) {
  return client.browser.request(path, {
    headers: { 'Accept': 'text/html', 'X-Forwarded-For': client.ip },
  })
}

// The status of the page `path` as a first visit gets it.
async function pageStatus(client: Guest, path: string) {
  const page = await html(client, path)
  return page.status
}

// What `/track/{number}` answers a guest browser that may not read the order: the lookup form.
const FORM_PAGE = '200 storefront/track'

// The status and component of the page `path` as a first visit gets it.
async function pageAt(client: Guest, path: string) {
  const page = await html(client, path)
  return `${page.status} ${page.page?.component}`
}

// `path` with the signature character at `index` replaced by another of the base64url alphabet.
function withChangedSignature(path: string, index: number) {
  const at = path.lastIndexOf('.') + 1 + index
  const next = path[at] === 'A' ? 'B' : 'A'
  return `${path.slice(0, at)}${next}${path.slice(at + 1)}`
}

// An hour ahead, for a link whose expiry is not the case.
const inAnHour = () => new Date(Date.now() + 3_600_000)

// The links that do not open an order, each made from the case's two orders.
const MISSES: { name: string; link: (orders: Orders) => Promise<string> }[] = [
  {
    name: 'an expired link',
    link: (orders) => linkOf(orders.guest, new Date(Date.now() - 60_000)),
  },
  {
    name: 'a link whose signature was changed',
    link: async (orders) => withChangedSignature(await linkOf(orders.guest), 10),
  },
  {
    name: 'a link signed with another key',
    link: (orders) => Promise.resolve(linkPath(signOrderLink(OTHER_KEY, orders.guest, inAnHour()))),
  },
  {
    name: 'a link signed for a number that is no order',
    link: () => linkOf(unknownNumber(), inAnHour()),
  },
  {
    name: "a link signed for an account's order",
    link: (orders) => linkOf(orders.account),
  },
]

test.group('T-ORD-014 the signed tracking link of a guest order', (group) => {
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

  test('T-ORD-014 a fresh browser that opens a guest order link is redirected to the tracking page, which it then reads, and nothing else [T-SEC-002]', async ({
    assert,
  }) => {
    const placed = await placedGuestOrder()
    const link = await linkOf(placed.number)
    const reader = await visitor()
    assert.equal(await pageAt(reader, trackPath(placed.number)), FORM_PAGE)

    const response = await open(reader, link)
    await response.text()
    assert.equal(response.status, 302)
    assert.equal(response.headers.get('location'), trackPath(placed.number))
    assert.include(cacheControl(response), 'private')
    assert.include(cacheControl(response), 'no-store')
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
    assert.equal(response.headers.get('x-robots-tag'), 'noindex')

    const view = await html(reader, trackPath(placed.number))
    assert.equal(view.status, 200)
    assert.equal(view.page?.component, 'storefront/track_order')
    assert.equal((view.page?.props.order as { number: string }).number, placed.number)
    assert.include(cacheControl(view), 'no-store')

    // The link opens the tracking page only, never the order-complete page of the browser that placed it.
    const complete = await html(reader, `/checkout/complete/${placed.number}`)
    assert.equal(complete.status, 404)
    assert.equal(complete.page?.component, 'errors/not_found')

    // The link is not used up: a second browser opens the order with it too.
    const second = await visitor()
    const again = await open(second, link)
    await again.text()
    assert.equal(again.status, 302)
    assert.equal(again.headers.get('location'), trackPath(placed.number))
    assert.equal(await pageStatus(second, trackPath(placed.number)), 200)
  })

  test(
    'T-ORD-014 {name} renders the lookup form with the expired-link notice and gives the browser nothing [T-SEC-002]'
  )
    .with(MISSES)
    .run(async ({ assert }, { link }) => {
      const guestOrder = await placedGuestOrder()
      const accountOrder = await placedAccountOrder()
      const path = await link({ guest: guestOrder.number, account: accountOrder.number })
      const reader = await visitor()

      const view = await html(reader, path)
      assert.equal(view.status, 200)
      assert.isNull(view.headers.get('location'))
      assert.equal(view.page?.component, 'storefront/track')
      assert.equal(view.page?.props.link_expired, true)
      assert.deepEqual(view.page?.props.seo, { canonical: `${appUrl}/track` })
      assert.notProperty(view.page!.props, 'order')
      assert.include(view.markup, NOTICE)
      // The form is still there to find the order with its number and mobile number.
      assert.include(view.markup, 'Find my order')
      assert.include(cacheControl(view), 'no-store')
      assert.equal(view.headers.get('referrer-policy'), 'no-referrer')
      assert.equal(view.headers.get('x-robots-tag'), 'noindex')

      assert.isNull(view.page?.props.order_number)

      // Nothing was written: the browser still reads neither order.
      for (const number of [guestOrder.number, accountOrder.number]) {
        assert.equal(await pageAt(reader, trackPath(number)), FORM_PAGE, number)
      }
    })

  test('T-ORD-014 the lookup form itself says nothing of a link', async ({ assert }) => {
    const view = await html(await visitor(), '/track')
    assert.equal(view.status, 200)
    assert.equal(view.page?.props.link_expired, false)
    assert.notInclude(view.markup, NOTICE)
  })

  test('T-ORD-014 a signed-in caller gets the 404 page for a guest order link and still cannot read the order [07 §4.6]', async ({
    assert,
  }) => {
    const placed = await placedGuestOrder()
    const link = await linkOf(placed.number)
    const { client } = await customer()

    const view = await html(client, link)
    assert.equal(view.status, 404)
    assert.equal(view.page?.component, 'errors/not_found')
    assert.notProperty(view.page!.props, 'order')
    assert.include(cacheControl(view), 'no-store')
    assert.equal(view.headers.get('referrer-policy'), 'no-referrer')
    assert.equal(await pageStatus(client, trackPath(placed.number)), 404)
  })

  test('T-ORD-014 a browser whose sign-in went stale opens the link as a guest, with no sign-in redirect that could carry the token [07 §3.3 row 3]', async ({
    assert,
  }) => {
    const placed = await placedGuestOrder()
    const link = await linkOf(placed.number)
    const { user, client } = await customer()
    // The password changed elsewhere, so this browser's session is stale.
    await db
      .from('users')
      .where('id', user.id)
      .update({ security_stamp: db.raw('gen_random_uuid()') })

    const response = await open(client, link)
    await response.text()
    assert.equal(response.status, 302)
    assert.equal(response.headers.get('location'), trackPath(placed.number))
    // The stale session was ended.
    assert.lengthOf(await db.from('sessions').where('user_id', user.id), 0)
    const view = await html(client, trackPath(placed.number))
    assert.equal(view.status, 200)
    assert.equal(view.page?.component, 'storefront/track_order')
    assert.isNull(view.page?.props.user)
  })

  test('T-ORD-014 a token of the wrong shape shows the lookup form with the notice and the headers, and gives the browser nothing', async ({
    assert,
  }) => {
    const placed = await placedGuestOrder()
    const link = await linkOf(placed.number)
    const token = link.slice(linkPath('').length)
    const reader = await visitor()
    const shapes: [string, string][] = [
      ['padded base64', `${token}=`],
      ['a short signature', token.slice(0, -1)],
      ['a lowercase number', token.replace(/^DN-\w+/, (number) => number.toLowerCase())],
      ['two parts', token.replace(/\.\d+\./, '.')],
      ['an expiry that is not digits', token.replace(/\.\d+\./, '.12x4.')],
      ['the number alone', placed.number],
    ]
    for (const [label, shape] of shapes) {
      assert.notEqual(shape, token, label)
      const view = await html(reader, linkPath(shape))
      assert.equal(view.status, 200, label)
      assert.equal(view.page?.component, 'storefront/track', label)
      assert.isTrue(view.page?.props.link_expired, label)
      assert.include(view.headers.get('cache-control') ?? '', 'no-store', label)
      assert.equal(view.headers.get('referrer-policy'), 'no-referrer', label)
    }
    assert.equal(await pageAt(reader, trackPath(placed.number)), FORM_PAGE)
  })
})
