// Ten guests who order at the same moment (T-PERF-001; docs/02 J-05, docs/06 §13.4), each from the
// product page to `placeOrder` as the browser does it: cart, quote, then the order with the quote's
// total and an idempotency key. All want the popular variant, some of them twice, so the last units
// go to a burst that wants more than is left. Whoever finds it sold out orders another product, so
// the rate of orders stays the same to the end.
import { sleep } from 'k6'
import { Counter } from 'k6/metrics'
import { other, popular } from './shop.js'
import { buyerAddress, codeOf, jsonOf, together, uuid, Visitor } from './visitor.js'

const GUESTS = 10
// A buyer whose first page is the busy page (docs/07 TM-24) asks again when it says, this often.
const BUSY_TRIES = 6
const BUSY_WAIT_S = 5
const placed = new Counter('orders_placed')
const refused = new Counter('orders_refused')
const wrong = new Counter('orders_wrong')
const turnedAway = new Counter('orders_turned_away')

const ADDRESS = {
  province_code: '3',
  district_code: '306',
  local_level_code: '30608',
  ward_no: 5,
  area_tole: 'Thamel',
  street_landmark: null,
}
// What the last units run out as (docs/06 §5.2, docs/05 §4.5).
const SOLD_OUT = ['OUT_OF_STOCK', 'CART_CHANGED']

// Each guest has a number of their own: open COD orders are counted by phone (docs/05 §4.1).
const newGuest = () => {
  const digits = Math.floor(Math.random() * 1e8)
    .toString()
    .padStart(8, '0')
  return { name: 'Load buyer', phone: `98${digits}`, email: null }
}

const visitorsOf = (buyers) => buyers.map((buyer) => buyer.visitor)

const add = (visitor, variantId, quantity) =>
  visitor.request('POST', '/api/v1/cart/items', 'add_to_cart', {
    body: { variant_id: variantId, quantity },
    expect: [200, 409],
  })

const place = (order) =>
  order.visitor.request('POST', '/api/v1/checkout/orders', 'place_order', {
    headers: { 'Idempotency-Key': order.key },
    body: {
      guest: { ...order.guest, age_confirmed: true },
      address: ADDRESS,
      payment_method: 'cod',
      expected_grand_total_minor: order.quote.grand_total.amount_minor,
      cart_version: order.quote.cart_version,
      customer_note: null,
    },
    expect: [201, 409],
  })

function markWrong(step, response) {
  wrong.add(1)
  console.warn(`${step} answered ${response.status} ${codeOf(response) || ''}`)
}

function settle(order, response) {
  if (response.status === 201) placed.add(1)
  else if (response.status === 409 && SOLD_OUT.includes(codeOf(response))) refused.add(1)
  else markWrong('placeOrder', response)
}

const askForPage = (buyers) =>
  together(visitorsOf(buyers), (visitor) =>
    visitor.request('GET', popular().path, 'order_page', { expect: [200, 503] })
  )

/*
 * The product page, which starts the session that the cart needs. Answers the buyers who got it.
 * They come all at once; those who are turned away then ask one after the other, as people do: ten
 * who asked again in the same millisecond would compete for the same free place every time.
 */
function openPage(buyers) {
  const pages = askForPage(buyers)
  let outside = buyers.filter((_, at) => pages[at].status === 503)
  for (let time = 2; outside.length > 0 && time <= BUSY_TRIES; time += 1) {
    sleep(BUSY_WAIT_S)
    outside = outside.filter((buyer) => askForPage([buyer])[0].status === 503)
  }
  turnedAway.add(outside.length)
  return buyers.filter((buyer) => !outside.includes(buyer))
}

export function orders() {
  const buyers = openPage(
    Array.from({ length: GUESTS }, () => ({
      visitor: new Visitor(buyerAddress()),
      guest: newGuest(),
      key: uuid(),
    }))
  )
  if (buyers.length === 0) return

  const added = together(visitorsOf(buyers), (visitor, at) =>
    add(visitor, popular().variant_id, at % 3 === 0 ? 2 : 1)
  )
  const ready = []
  buyers.forEach((buyer, at) => {
    const response = added[at]
    if (response.status === 200) ready.push(buyer)
    else if (codeOf(response) === 'OUT_OF_STOCK') {
      refused.add(1)
      const instead = buyer.visitor.send('POST', '/api/v1/cart/items', 'add_to_cart', {
        body: { variant_id: other().variant_id, quantity: 1 },
      })
      if (instead.status === 200) ready.push(buyer)
      else markWrong('addCartItem', instead)
    } else markWrong('addCartItem', response)
  })
  if (ready.length === 0) return

  const quotes = together(visitorsOf(ready), (visitor, at) =>
    visitor.request('POST', '/api/v1/checkout/quote', 'quote', {
      body: { guest: ready[at].guest, address: ADDRESS, payment_method: 'cod' },
    })
  )
  const buying = []
  ready.forEach((buyer, at) => {
    const answer = jsonOf(quotes[at])
    if (quotes[at].status !== 200 || !answer) markWrong('quoteCheckout', quotes[at])
    // The quote says what is gone since the cart; the checkout then offers no order.
    else if (answer.data.problems.length > 0) refused.add(1)
    else buying.push({ ...buyer, quote: answer.data })
  })
  if (buying.length === 0) return

  const answers = together(visitorsOf(buying), (visitor, at) => place(buying[at]))
  buying.forEach((order, at) => {
    let response = answers[at]
    // An order that must wait for another one is asked again with the same key (docs/06 §7).
    if (response.status === 409 && codeOf(response) === 'CONFLICT') {
      sleep(1)
      response = order.visitor.perform(place(order))
    }
    settle(order, response)
  })
}
