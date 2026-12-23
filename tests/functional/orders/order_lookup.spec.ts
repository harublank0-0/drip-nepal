import { randomInt } from 'node:crypto'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { GUEST_ORDERS_KEPT } from '#controllers/support/guest_orders'
import { resetDeliveryFeeCache } from '#modules/logistics/delivery_fee'
import { clientNetwork } from '#modules/platform/rate_limits'
import { resetCheckoutStatusCache } from '#modules/platform/settings'
import { normalizeOrderNumber } from '#shared/constants/orders'
import {
  PHONE,
  call,
  customer,
  forgetMade,
  placedAccountOrder,
  placedGuestOrder,
  recipientPhoneHash,
  setSetting,
  visitor,
} from '#tests/support/checkout'
import { forgetKeys, type Guest } from '#tests/support/identity'
import { html, visit } from '#tests/support/inertia_pages'
import { useJobBoss } from '#tests/support/jobs'
import { insertGuestOrder } from '#tests/support/schema_rows'

/*
 * `lookupOrder` (name proposed; `POST /api/v1/orders/lookup`; docs/01 §4.7; 07
 * §4.6; 06 §9.1; 02 J-07 steps 1 and 2; R1-S part 5a). Orders are placed through
 * the real `placeOrder` (`tee`: black M twice and white M once, 399700 to pay), by
 * guests and by a signed-in customer, each on a client network of its own; the
 * buyer who looks an order up is another browser on another network, as a guest
 * whose session ended is.
 *
 * - T-ORD-013 (new), the lookup: a guest order is found by its number, in any case
 *   and with spaces around it, and the mobile number in the forms the address
 *   book accepts; the answer is 200 `{ data: { number, url } }` with the page's
 *   `/track/{number}`, and the same browser then reads that page, while a browser
 *   that did not look the number up still does not (T-SEC-002, the guest tracking
 *   case). It works while `checkout_enabled` is off, because tracking is not
 *   checkout.
 * - T-ORD-013, what a lookup gives (T-SEC-002): the tracking page only. A browser
 *   that looked an order up but did not place it gets the 404 page at
 *   `/checkout/complete/{number}`, and `/checkout` still sends it to `/cart` when
 *   it has no cart, because the checkout recovery reads only the orders it placed
 *   (`guest_orders`, while a lookup writes `tracked_orders`). Five lookups of
 *   other orders in the browser that placed an order do not take its
 *   order-complete page away.
 * - T-ORD-013, the misses (T-SEC-002): an unknown number, a wrong phone, an
 *   account's order with its recipient's phone and a signed-in caller with the
 *   right pair all answer the same 404 `NOT_FOUND`, with one `detail` and a body
 *   that differs only by its request ID, and none of them gives the caller the
 *   page.
 * - T-ORD-013, the refusals: a malformed number or phone, a member the operation
 *   does not take and a query parameter are refused before anything is read.
 * - T-ORD-013, the limits (06 §9.1 [Assumption]): the 6th lookup of one number from
 *   one network in an hour is 429 `RATE_LIMITED` with `Retry-After`, while another
 *   network still finds the order; a network past its own 5 takes no backstop
 *   point, so after three networks spent 5 each and one of them was refused 6
 *   more times, a fourth network's 5 lookups are still read (points 16 to 20), and
 *   only then is the 21st lookup of the number, from a fifth network with the
 *   right pair, 429; the 31st call of one network is 429 whatever the number, a
 *   malformed call (422) having taken its point too, and another network is not
 *   affected.
 *
 * The limiter store commits on its own connection, so each test deletes the keys
 * it made (docs/10 §3.3): the networks' through `forgetMade`, the numbers' here.
 */

const LOOKUP = '/api/v1/orders/lookup'
const MISS_DETAIL = "We couldn't find an order with that number and mobile number."

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'
// A well-formed number that no order has (32^7 of them; a placed order's number is drawn the same way).
const unknownNumber = () =>
  `DN-${Array.from({ length: 7 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('')}`

// The numbers a test looked up, and from which networks, whose per-number limiter keys it deletes.
const looked = new Set<string>()
const lookedFrom = new Map<string, [string, string]>()
function lookup(client: Guest, body: Record<string, unknown>) {
  if (typeof body.order_number === 'string') {
    const number = normalizeOrderNumber(body.order_number)
    const network = clientNetwork(client.ip)
    looked.add(number)
    lookedFrom.set(`${number} ${network}`, [number, network])
  }
  return call(client, 'POST', LOOKUP, body)
}

// The status and component of the page `path` as a first visit gets it.
async function pageAt(client: Guest, path: string) {
  const page = await html(client, path)
  return `${page.status} ${page.page?.component}`
}

// What `/track/{number}` answers a guest browser that may not read the order: the lookup form.
const FORM_PAGE = '200 storefront/track'

// The status of the page `path` as a first visit gets it.
async function pageStatus(client: Guest, path: string) {
  const page = await html(client, path)
  return page.status
}

// A problem body without its `request_id`, which differs per request.
const withoutRequestId = (body: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(body).filter(([member]) => member !== 'request_id'))

const problemFields = (body: { errors?: { field: string | null; code: string }[] }) =>
  (body.errors ?? []).map((item) => [item.field, item.code])

const retryAfter = (response: { headers: Headers }) => response.headers.get('retry-after') ?? ''

test.group('T-ORD-013 the order lookup', (group) => {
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

  test('T-ORD-013 a guest order is found by its number, in any case, and the mobile number, in the forms the address book takes; the same browser then reads its tracking page [T-SEC-002]', async ({
    assert,
  }) => {
    const placed = await placedGuestOrder()
    const finder = await visitor()
    const stranger = await visitor()
    const path = `/track/${placed.number}`

    // Before any lookup this browser holds no right to the page.
    assert.equal(await pageAt(finder, path), FORM_PAGE)

    const forms: [string, string][] = [
      [placed.number, PHONE],
      [placed.number.toLowerCase(), '+9779841234567'],
      [`  ${placed.number}  `, '984 123-4567'],
      [placed.number, '09841234567'],
    ]
    for (const [number, phone] of forms) {
      const response = await lookup(finder, { order_number: number, phone })
      assert.equal(response.status, 200, `${number} ${phone}: ${response.text}`)
      assert.deepEqual(response.body, { data: { number: placed.number, url: path } })
      assert.include(response.headers.get('cache-control') ?? '', 'no-store')
    }

    // The browser that looked it up reads the page, as a first visit and as a client-side one.
    const view = await html(finder, path)
    assert.equal(view.status, 200)
    assert.equal(view.page?.component, 'storefront/track_order')
    assert.equal((view.page?.props.order as { number: string }).number, placed.number)
    const visited = await visit(finder, path)
    assert.equal(visited.status, 200)
    assert.equal(visited.page.component, 'storefront/track_order')

    // Another browser that did not look it up does not read it; the browser that placed the order
    // still does, from the list `placeOrder` gave its session.
    assert.equal(await pageAt(stranger, path), FORM_PAGE)
    assert.equal(await pageStatus(placed.client, path), 200)
  })

  test('T-ORD-013 a lookup writes nothing: the order is the same afterwards', async ({
    assert,
  }) => {
    const placed = await placedGuestOrder()
    const finder = await visitor()
    const before = await db.from('orders').where('number', placed.number).firstOrFail()
    const response = await lookup(finder, { order_number: placed.number, phone: PHONE })
    assert.equal(response.status, 200, response.text)
    const after = await db.from('orders').where('number', placed.number).firstOrFail()
    assert.deepEqual(after, before)
  })

  test('T-ORD-013 a lookup opens the tracking page only: the browser that looked the order up but did not place it gets the 404 page at /checkout/complete, and /checkout still sends it to /cart [T-SEC-002]', async ({
    assert,
  }) => {
    const placed = await placedGuestOrder()
    const finder = await visitor()
    const completePath = `/checkout/complete/${placed.number}`

    const found = await lookup(finder, { order_number: placed.number, phone: PHONE })
    assert.equal(found.status, 200, found.text)
    assert.equal(await pageStatus(finder, `/track/${placed.number}`), 200)

    // The order-complete page is for the browser that placed the order: the lookup does not open it.
    const complete = await html(finder, completePath)
    assert.equal(complete.status, 404)
    assert.equal(complete.page?.component, 'errors/not_found')
    assert.notProperty(complete.page!.props, 'order')
    const completeVisit = await visit(finder, completePath)
    assert.equal(completeVisit.status, 404)
    assert.notProperty(completeVisit.page.props, 'order')

    // The checkout recovery looks among the orders this browser placed: with no cart and none placed, it is the redirect.
    const checkout = await html(finder, '/checkout')
    assert.equal(checkout.status, 302)
    assert.equal(checkout.headers.get('location'), '/cart')

    // The browser that placed the order still reads both pages.
    assert.equal(await pageStatus(placed.client, completePath), 200)
    assert.equal(await pageStatus(placed.client, `/track/${placed.number}`), 200)
  })

  test('T-ORD-013 five lookups of other orders in the browser that placed an order do not take its order-complete page away [T-SEC-002]', async ({
    assert,
  }) => {
    const placed = await placedGuestOrder()
    const completePath = `/checkout/complete/${placed.number}`
    assert.equal(await pageStatus(placed.client, completePath), 200)

    // Five other guest orders whose buyer gave `PHONE`, each looked up from the browser that placed the first.
    const others: string[] = []
    for (let n = 0; n < GUEST_ORDERS_KEPT; n++) {
      const other = await insertGuestOrder({ contact_phone_hash: recipientPhoneHash() })
      others.push(other.number)
    }
    for (const number of others) {
      const response = await lookup(placed.client, { order_number: number, phone: PHONE })
      assert.equal(response.status, 200, `${number}: ${response.text}`)
    }

    // The placed order keeps its pages; the five looked-up ones open their tracking pages and no more.
    assert.equal(await pageStatus(placed.client, completePath), 200)
    assert.equal(await pageStatus(placed.client, `/track/${placed.number}`), 200)
    for (const number of others) {
      assert.equal(await pageStatus(placed.client, `/track/${number}`), 200, number)
      assert.equal(await pageStatus(placed.client, `/checkout/complete/${number}`), 404, number)
    }
  })

  test('T-ORD-013 every miss answers the same 404 with one detail and no more than the request ID to tell them apart; none gives the browser the page [T-SEC-002]', async ({
    assert,
  }) => {
    const guest = await placedGuestOrder()
    const account = await placedAccountOrder()
    // The account's order holds its recipient's phone hash: it is the account rule, not a bad hash, that refuses it.
    const row = await db.from('orders').where('number', account.number).firstOrFail()
    assert.isNotNull(row.customer_user_id)
    assert.isTrue(Buffer.from(row.contact_phone_hash).equals(recipientPhoneHash()))

    const finder = await visitor()
    const signedIn = await customer()
    const misses: [string, Guest, Record<string, unknown>][] = [
      ['an unknown number', finder, { order_number: unknownNumber(), phone: PHONE }],
      ['a wrong phone', finder, { order_number: guest.number, phone: '9861234567' }],
      [
        'an account order with its recipient phone',
        finder,
        { order_number: account.number, phone: PHONE },
      ],
      [
        'a signed-in caller with the right pair',
        signedIn.client,
        { order_number: guest.number, phone: PHONE },
      ],
    ]
    const bodies: Record<string, unknown>[] = []
    const types = new Set<string | null>()
    for (const [label, client, body] of misses) {
      const response = await lookup(client, body)
      assert.equal(response.status, 404, `${label}: ${response.text}`)
      assert.equal(response.body.code, 'NOT_FOUND', label)
      assert.equal(response.body.detail, MISS_DETAIL, label)
      bodies.push(withoutRequestId(response.body))
      types.add(response.headers.get('content-type'))
    }
    for (const body of bodies) assert.deepEqual(body, bodies[0])
    assert.lengthOf([...types], 1)
    assert.include(String([...types][0]), 'application/problem+json')

    // No miss gave a browser the page of a real order.
    assert.equal(await pageAt(finder, `/track/${guest.number}`), FORM_PAGE)
    assert.equal(await pageAt(finder, `/track/${account.number}`), FORM_PAGE)
    assert.equal(await pageStatus(signedIn.client, `/track/${guest.number}`), 404)
    // The account still reads its own order, and the guest browser its own.
    assert.equal(await pageStatus(account.client, `/track/${account.number}`), 200)
    assert.equal(await pageStatus(guest.client, `/track/${guest.number}`), 200)
  })

  test('T-ORD-013 a malformed number or phone is 422 on its member; an unknown member is 422 unknown_field; a query parameter is 400', async ({
    assert,
  }) => {
    const finder = await visitor()
    const refusal = async (body: Record<string, unknown>) => {
      const response = await lookup(finder, body)
      assert.equal(response.status, 422, response.text)
      assert.equal(response.body.code, 'VALIDATION_FAILED')
      return problemFields(response.body)
    }
    const good = { order_number: 'DN-4K7Q2M9', phone: PHONE }

    for (const orderNumber of [
      'DN-4K7Q2MI',
      'DN-4K7Q2M',
      'DN-4K7Q2M9A',
      'DN-4K7Q2M9-1',
      '4K7Q2M9',
    ]) {
      assert.deepEqual(
        await refusal({ ...good, order_number: orderNumber }),
        [['order_number', 'regex']],
        orderNumber
      )
    }
    for (const phone of ['0123456789', '9141234567', '01-4123456', '98412345']) {
      assert.deepEqual(await refusal({ ...good, phone }), [['phone', 'nepal_mobile']], phone)
    }
    assert.deepEqual(await refusal({ phone: PHONE }), [['order_number', 'required']])
    assert.deepEqual(await refusal({ order_number: good.order_number }), [['phone', 'required']])
    assert.deepEqual(await refusal({ ...good, order_number: 4_000_000 }), [
      ['order_number', 'string'],
    ])
    assert.deepEqual(await refusal({ ...good, shop_id: 'x' }), [['shop_id', 'unknown_field']])
    assert.deepEqual(await refusal({ ...good, customer_user_id: 'x' }), [
      ['customer_user_id', 'unknown_field'],
    ])

    const query = await call(finder, 'POST', `${LOOKUP}?number=DN-4K7Q2M9`, good)
    assert.equal(query.status, 400, query.text)
    assert.equal(query.body.code, 'INVALID_QUERY_PARAMETER')
  })

  test('T-ORD-013 the lookup works while checkout is off: tracking is not checkout', async ({
    assert,
  }) => {
    const placed = await placedGuestOrder()
    const finder = await visitor()
    await setSetting('checkout_enabled', false)
    resetCheckoutStatusCache()
    const response = await lookup(finder, { order_number: placed.number, phone: PHONE })
    assert.equal(response.status, 200, response.text)
    assert.equal(response.body.data.number, placed.number)
    assert.equal(await pageStatus(finder, `/track/${placed.number}`), 200)
  })

  test('T-ORD-013 the 6th lookup of one number from one network in an hour is 429 with Retry-After, with the right pair too, while another network still finds the order', async ({
    assert,
  }) => {
    const placed = await placedGuestOrder()
    const guesser = await visitor()
    for (let attempt = 1; attempt <= 5; attempt++) {
      const response = await lookup(guesser, { order_number: placed.number, phone: '9861234567' })
      assert.equal(response.status, 404, `attempt ${attempt}: ${response.text}`)
    }
    const sixth = await lookup(guesser, { order_number: placed.number, phone: PHONE })
    assert.equal(sixth.status, 429, sixth.text)
    assert.equal(sixth.body.code, 'RATE_LIMITED')
    assert.match(retryAfter(sixth), /^[1-9]\d*$/)
    assert.isAtMost(Number(retryAfter(sixth)), 3600)
    // The refused call gave no right to the page.
    assert.equal(await pageAt(guesser, `/track/${placed.number}`), FORM_PAGE)
    // The buyer, on another network, is not locked out by one network's guesses.
    const finder = await visitor()
    const found = await lookup(finder, { order_number: placed.number, phone: PHONE })
    assert.equal(found.status, 200, found.text)
    // Another number is not affected by this number's points on the guessing network.
    const other = await lookup(guesser, { order_number: unknownNumber(), phone: PHONE })
    assert.equal(other.status, 404, other.text)
  })

  test('T-ORD-013 the 21st lookup of one number in an hour, from any networks, is 429 with the right pair too; a network past its own 5 takes no backstop point', async ({
    assert,
  }) => {
    const placed = await placedGuestOrder()
    const wrongPhone = { order_number: placed.number, phone: '9861234567' }
    // Three networks spend 5 each: 15 of the number's 20 backstop points.
    const guessers = [await visitor(), await visitor(), await visitor()]
    for (const [index, guesser] of guessers.entries()) {
      for (let attempt = 1; attempt <= 5; attempt++) {
        const response = await lookup(guesser, wrongPhone)
        assert.equal(
          response.status,
          404,
          `network ${index + 1}, attempt ${attempt}: ${response.text}`
        )
      }
    }
    // One of them goes on: each call is refused on its own key, before the backstop is charged.
    for (let attempt = 6; attempt <= 11; attempt++) {
      const refused = await lookup(guessers[0], { order_number: placed.number, phone: PHONE })
      assert.equal(refused.status, 429, `network 1, attempt ${attempt}: ${refused.text}`)
      assert.equal(refused.body.code, 'RATE_LIMITED')
    }
    // Those 6 refusals took no backstop point, so a fourth network's 5 lookups (points 16 to 20) are all read.
    const fourth = await visitor()
    for (let attempt = 1; attempt <= 5; attempt++) {
      const response = await lookup(fourth, wrongPhone)
      assert.equal(response.status, 404, `network 4, attempt ${attempt}: ${response.text}`)
    }
    // 20 points are spent on the number; the 21st lookup, from a fifth network with the right pair, is refused.
    const finder = await visitor()
    const twentyFirst = await lookup(finder, { order_number: placed.number, phone: PHONE })
    assert.equal(twentyFirst.status, 429, twentyFirst.text)
    assert.equal(twentyFirst.body.code, 'RATE_LIMITED')
    assert.match(retryAfter(twentyFirst), /^[1-9]\d*$/)
    assert.equal(await pageAt(finder, `/track/${placed.number}`), FORM_PAGE)
  })

  test('T-ORD-013 the 31st lookup of one network in an hour is 429, whatever the number, a malformed call having taken its point too, and another network is not affected', async ({
    assert,
  }) => {
    const placed = await placedGuestOrder()
    const busy = await visitor()
    const quiet = await visitor()
    for (let attempt = 1; attempt <= 30; attempt++) {
      // Every third call is malformed (422): it takes the network's point all the same.
      if (attempt % 3 === 0) {
        const malformed = await lookup(busy, { order_number: 'DN-BAD', phone: PHONE })
        assert.equal(malformed.status, 422, `attempt ${attempt}: ${malformed.text}`)
        continue
      }
      const response = await lookup(busy, { order_number: unknownNumber(), phone: PHONE })
      assert.equal(response.status, 404, `attempt ${attempt}: ${response.text}`)
    }
    const next = await lookup(busy, { order_number: placed.number, phone: PHONE })
    assert.equal(next.status, 429, next.text)
    assert.equal(next.body.code, 'RATE_LIMITED')
    assert.match(retryAfter(next), /^[1-9]\d*$/)
    assert.equal(await pageAt(busy, `/track/${placed.number}`), FORM_PAGE)
    // Past the limit a malformed body is refused too: the network's point is taken before the body is read.
    const malformed = await lookup(busy, { order_number: 'DN-BAD', phone: PHONE })
    assert.equal(malformed.status, 429, malformed.text)

    const fine = await lookup(quiet, { order_number: placed.number, phone: PHONE })
    assert.equal(fine.status, 200, fine.text)
  })
})
