import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import type { HttpContext } from '@adonisjs/core/http'
import { readsCartCount } from '#config/inertia'
import { cartCountProp } from '#middleware/inertia_middleware'
import { FACTORY_PASSWORD, UserFactory } from '#database/factories/user_factory'
import { guestTokenHash, newGuestToken } from '#modules/cart/domain/guest_token'
import { clientNetwork } from '#modules/platform/rate_limits'
import { resetChatEnabledCache } from '#modules/platform/settings'
import { world } from '#tests/support/catalog'
import { setSetting } from '#tests/support/checkout'
import { send, signIn, statusOf } from '#tests/support/courier_http'
import {
  LOG_IN_PATH,
  forgetKeys,
  forgetLogin,
  guest,
  postJson,
  randomIPv4,
  type Guest,
} from '#tests/support/identity'
import { useJobBoss } from '#tests/support/jobs'
import { chatSwitchedOn } from '#tests/support/live'
import { createOwnerShop, setShopStatus } from '#tests/support/shops'
import { publishedPlain, publishedTee } from '#tests/support/storefront_products'

/*
 * The cart page and the header's cart count (docs/08 §2.2, §2.7, §11.3; 02
 * J-03, AC-J03-01 to AC-J03-04, AC-J03-06, AC-J03-07; 01 FR-CART-002,
 * FR-CART-003 without the shipping estimate; R1-S part 4c). Products are made
 * through the real operations (`publishedTee`: black M with 2 to sell, black L
 * with none, white M with 15), carts through the cart's own API, as the browser
 * makes them; prices, stock and statuses are then changed on their rows. What
 * the browser does after it renders (the writes, focus, the announcements) is
 * checked in a browser; the rules behind it are the unit tests of T-UI-015 and
 * T-UI-016.
 *
 * - T-UI-052 (new): `/cart` renders 200 for a guest with items and for a
 *   signed-in user with items, in the server HTML and as an Inertia visit,
 *   `noindex` and never stored, with the server's cart grouped by shop, each
 *   group's subtotal, the cart's subtotal, a line's compare-at price and the
 *   line saying delivery is worked out at checkout; a price change, low
 *   stock, a sold-out line and an unavailable one each show their summary and
 *   their notice and offer their actions, with "Checkout" a button and not a
 *   link; the empty cart shows the empty state for a guest and a user, makes
 *   no cart and sets no cookie; the sign-in merge notices show once on the cart
 *   page and are gone on the next visit, whatever other page was read between.
 * - T-UI-052, the shared `cart_count`: 0 without a cart and the sum of the
 *   quantities with one, a guest's by the cookie and a signed-in user's by the
 *   user (the cookie ignored), on every storefront page; never a cart or a
 *   cookie made, set or cleared; not read for the seller pages (0 there); a
 *   failed read gives 0 and logs the class and the SQLSTATE only.
 * - T-UI-052, the header's cart link: on every storefront page, with the
 *   count in its name ("Cart, 3 items"), after the account part, with no
 *   `hidden` class and a hit area of 44 px on phones (AC-J03-07, 08 §6.4).
 *
 * The limiter store commits on its own connection, so each test deletes the
 * keys it made (docs/10 §3.3).
 */
const CART = '/api/v1/cart'
const ITEMS = '/api/v1/cart/items'
const COOKIE = 'dripnepal_cart'
const npr = (amountMinor: number) => ({ amount_minor: amountMinor, currency: 'NPR' })
const TEE = 'Organic cotton crew tee'

const networks: string[] = []
const users: string[] = []
const tokenKeys: string[] = []
const signIns: { email: string; ip: string }[] = []

async function forgetMade() {
  for (const network of networks.splice(0)) await forgetKeys('cart_guest_ip', network)
  for (const id of users.splice(0)) {
    await forgetKeys('api_user', id)
    await forgetKeys('cart_add', id)
  }
  for (const hex of tokenKeys.splice(0)) {
    await forgetKeys('cart_add', hex)
    await forgetKeys('cart_guest', hex)
  }
  for (const { email, ip } of signIns.splice(0)) await forgetLogin(email, ip)
}

// A guest on a client network of their own.
async function visitor(): Promise<Guest> {
  const ip = randomIPv4()
  networks.push(clientNetwork(ip))
  return guest(ip)
}

// A signed-in user, active, with a cart of their own to fill.
async function customer() {
  const user = await UserFactory.create()
  await user.refresh()
  users.push(user.id)
  const ip = randomIPv4()
  networks.push(clientNetwork(ip))
  const client: Guest = { browser: await signIn(user.id), ip }
  return { user, client }
}

const call = (client: Guest, method: string, path: string, body?: unknown) =>
  send(client.browser, method, path, body, { 'X-Forwarded-For': client.ip })
const add = (client: Guest, variantId: string, quantity = 1) =>
  call(client, 'POST', ITEMS, { variant_id: variantId, quantity })
const getCart = (client: Guest) => call(client, 'GET', CART)

// The guest's cart cookie as the browser holds it, and its limiter keys for the clean-up.
function tokenOf(client: Guest) {
  const token = client.browser.cookie(COOKIE)
  if (token) tokenKeys.push((guestTokenHash(token) as Buffer).toString('hex'))
  return token
}

// The cookies a browser would send if it held the session of `client` and `value` as its cart cookie.
function cartCookieHeader(client: Guest, value: string) {
  const session = client.browser.cookie('dripnepal_session')
  const xsrf = client.browser.cookie('XSRF-TOKEN')
  return {
    Cookie: [`dripnepal_session=${session}`, `XSRF-TOKEN=${xsrf}`, `${COOKIE}=${value}`].join('; '),
  }
}

// The `Set-Cookie` lines of the cart cookie in a response: set or cleared.
const cartCookies = (response: { headers: Headers }) =>
  response.headers.getSetCookie().filter((cookie) => cookie.startsWith(`${COOKIE}=`))

type CartProps = {
  version: number
  item_count: number
  shops: {
    shop: { slug: string; name: string; active: boolean }
    items: {
      id: string
      variant_id: string
      image: { alt: string; src: string; srcset: string } | null
      compare_at: { amount_minor: number } | null
    }[]
    items_subtotal: { amount_minor: number; currency: string }
  }[]
  items_subtotal: { amount_minor: number; currency: string }
  notices: { kind: string; cart_item_id: string | null }[]
}
type Page = { component: string; props: Record<string, unknown> }

// A page as a first visit gets it: the status, the headers, the markup without the page's data, and that data.
async function html(client: Guest, path: string, headers: Record<string, string> = {}) {
  const response = await client.browser.request(path, {
    headers: { 'Accept': 'text/html', 'X-Forwarded-For': client.ip, ...headers },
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

const cartOf = (page: Page | null) => page!.props.cart as CartProps

// The cart count the shared prop holds on a page.
async function countOn(client: Guest, path: string, headers: Record<string, string> = {}) {
  const view = await html(client, path, headers)
  return { status: view.status, count: view.page?.props.cart_count }
}

const headerOf = (markup: string) =>
  markup.slice(markup.indexOf('<header'), markup.indexOf('</header>'))

// The cart link's opening tag in the header.
const cartLinkOf = (markup: string) =>
  /<a\b[^>]*href="\/cart"[^>]*>/.exec(headerOf(markup))?.[0] ?? null

const cartCount = async () => {
  const rows = await db.from('carts').select('id')
  return rows.length
}
const linesOf = (cartId: string) =>
  db.from('cart_items').where('cart_id', cartId).orderBy('created_at').orderBy('id')
const tokenCartId = async (token: string) => {
  const cart = await db
    .from('carts')
    .where('guest_token_hash', guestTokenHash(token) as Buffer)
    .firstOrFail()
  return cart.id as string
}
// Distinct creation times in the order of `lineIds`, so the order of lines is not left to chance.
async function orderLines(lineIds: string[]) {
  for (const [index, id] of lineIds.entries()) {
    await db
      .from('cart_items')
      .where('id', id)
      .update({ created_at: new Date(Date.UTC(2026, 10, 1, 0, index)) })
  }
}

async function tee() {
  const w = await world()
  const made = await publishedTee(w)
  return {
    w,
    made,
    bm: made.variants.get('BM')!,
    bl: made.variants.get('BL')!,
    wm: made.variants.get('WM')!,
  }
}

// The product page's path.
const teePath = (publicId: string) => `/p/organic-cotton-crew-tee-${publicId.toLowerCase()}`

test.group('T-UI-052 the cart page', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.teardown(forgetMade)

  test('T-UI-052 /cart renders 200 for a guest with items, grouped by shop, with the subtotals, a compare-at price and the delivery note [AC-J03-01, AC-J03-06]', async ({
    assert,
  }) => {
    const first = await tee()
    const second = await world()
    const plain = await publishedPlain(second, { priceMinor: 50000, onHand: 5 })
    const pl = plain.variants.get('PL')!
    const client = await visitor()
    assert.equal(await statusOf(add(client, pl, 3)), 200)
    assert.equal(await statusOf(add(client, first.wm, 1)), 200)
    assert.equal(await statusOf(add(client, first.bm, 2)), 200)
    // Every line of the test is created at one instant: set the order the page must show.
    const lines = await linesOf(await tokenCartId(tokenOf(client)!))
    const lineOf = (variantId: string) => lines.find((line) => line.variant_id === variantId)!
    await orderLines([lineOf(pl).id, lineOf(first.wm).id, lineOf(first.bm).id])

    const view = await html(client, '/cart')
    assert.equal(view.status, 200)
    assert.equal(view.page?.component, 'storefront/cart')
    // Personal and not for the index (ADR-0017 decision 8).
    assert.equal(view.headers.get('x-robots-tag'), 'noindex')
    assert.equal(view.headers.get('cache-control'), 'private, no-store')
    assert.include(view.markup, 'name="robots" content="noindex"')
    assert.lengthOf(cartCookies(view), 0)

    // The server's cart: shops by their earliest line, each with its own subtotal.
    const cart = cartOf(view.page)
    assert.deepEqual(
      cart.shops.map((entry) => [entry.shop.slug, entry.items.length, entry.items_subtotal]),
      [
        [second.shop.slug, 1, npr(150000)],
        [first.w.shop.slug, 2, npr(389700)],
      ]
    )
    assert.deepEqual(cart.items_subtotal, npr(539700))
    assert.equal(cart.item_count, 6)
    assert.deepEqual(cart.notices, [])
    // Each shop says whether it takes chats, for the chat link (T-UI-072); `getCart` says nothing.
    assert.deepEqual(
      cart.shops.map((entry) => entry.shop.active),
      [true, true]
    )
    const answer = await getCart(client)
    for (const entry of answer.body.data.shops) {
      assert.sameMembers(Object.keys(entry.shop), ['slug', 'name'])
    }
    // Black M's image as `<img>` takes it, with no public store set up in the tests; no keys leak.
    assert.deepEqual(cart.shops[1].items[1].image, { alt: 'Black tee, back', src: '', srcset: '' })
    assert.notInclude(JSON.stringify(cart), 'srcset_keys')

    const text = view.markup
    for (const expected of [
      `Sold by ${second.shop.name}`,
      `Sold by ${first.w.shop.name}`,
      `Subtotal for ${second.shop.name}`,
      `Subtotal for ${first.w.shop.name}`,
      'Rs\u00a01,500',
      'Rs\u00a03,897',
      'Rs\u00a05,397',
      'Delivery is worked out at checkout.',
      'Order summary',
      `href="${teePath(first.made.publicId)}"`,
      'Colour: Black, Size: M',
    ]) {
      assert.include(text, expected)
    }
    // Black M's compare-at price is struck through, for information only (AC-J03-06).
    assert.match(text, /<s[^>]*>[\s\S]*?Rs\u00a01,599<\/s>/)
    assert.match(text, /<a[^>]*href="\/checkout"[^>]*>Checkout<\/a>/)
    // Nothing is flagged, so no summary and no notice.
    assert.notInclude(text, 'in your cart changed')
    // The header's cart link carries the cart's count.
    assert.include(text, 'Cart, 6 items')

    // The same cart as a client-side visit (AC-J03-01: SSR and client navigation).
    await client.browser.open('/')
    const visit = (await client.browser.props('/cart')) as { cart: CartProps }
    assert.deepEqual(visit.cart, cart)
  })

  test('T-UI-052 /cart renders 200 for a signed-in user with items [AC-J03-01]', async ({
    assert,
  }) => {
    const { wm } = await tee()
    const { user, client } = await customer()
    assert.equal(await statusOf(add(client, wm, 2)), 200)

    const view = await html(client, '/cart')
    assert.equal(view.status, 200)
    assert.equal(view.page?.component, 'storefront/cart')
    assert.equal((view.page!.props.user as { id: string }).id, user.id)
    const cart = cartOf(view.page)
    assert.equal(cart.item_count, 2)
    assert.deepEqual(cart.items_subtotal, npr(259800))
    assert.lengthOf(cart.shops, 1)
    assert.include(view.markup, 'Rs\u00a02,598')
    assert.include(view.markup, 'Cart, 2 items')
    // The page shows what `getCart` answers for the user.
    const api = await getCart(client)
    assert.equal(api.body.data.version, cart.version)
    assert.equal(api.body.data.item_count, cart.item_count)
  })

  test('T-UI-052 a price change, low stock, a sold-out line and an unavailable one show their summary and notices, and Checkout asks first [AC-J03-03, AC-J03-04]', async ({
    assert,
  }) => {
    const a = await tee()
    const b = await world()
    const plain = await publishedPlain(b, { priceMinor: 50000, onHand: 5 })
    const c = await world()
    const suspended = await publishedPlain(c, { priceMinor: 70000, onHand: 5 })
    const client = await visitor()
    assert.equal(await statusOf(add(client, a.wm, 1)), 200)
    assert.equal(await statusOf(add(client, a.bm, 2)), 200)
    assert.equal(await statusOf(add(client, plain.variants.get('PL')!, 2)), 200)
    assert.equal(await statusOf(add(client, suspended.variants.get('PL')!, 1)), 200)
    const lines = await linesOf(await tokenCartId(tokenOf(client)!))
    const idOf = (variantId: string) => lines.find((line) => line.variant_id === variantId)!.id
    await orderLines([
      idOf(a.wm),
      idOf(a.bm),
      idOf(plain.variants.get('PL')!),
      idOf(suspended.variants.get('PL')!),
    ])
    // White M goes from Rs 1,299 to Rs 1,399; black M keeps 1 to sell (2 on hand, 1 reserved);
    // the plain product sells out; the other shop is suspended.
    await db.from('product_variants').where('id', a.wm).update({ price_minor: 139900 })
    await db.from('inventory_items').where('variant_id', a.bm).update({ on_hand: 2 })
    await db
      .from('inventory_items')
      .where('variant_id', plain.variants.get('PL')!)
      .update({ on_hand: 0 })
    await setShopStatus(c.shop.shopId, 'suspended')

    const view = await html(client, '/cart')
    assert.equal(view.status, 200)
    const cart = cartOf(view.page)
    assert.sameMembers(
      cart.notices.map((notice) => notice.kind),
      ['price_changed', 'insufficient_stock', 'out_of_stock', 'unavailable']
    )
    // The totals leave out the sold-out and the unavailable line: 139900 + 2 × 129900.
    assert.deepEqual(cart.items_subtotal, npr(399700))
    assert.deepEqual(
      cart.shops.map((entry) => entry.items_subtotal.amount_minor),
      [399700, 0, 0]
    )
    // The suspended shop does not take chats, which the chat link's rule reads (T-UI-072), and the
    // page is told only that: a customer or a guest may not learn the shop's status (07 §4.4).
    assert.deepEqual(
      cart.shops.map((entry) => entry.shop.active),
      [true, true, false]
    )
    assert.notMatch(JSON.stringify(cart), /suspended|closed|pending_review|rejected/)
    assert.deepEqual(Object.keys(cart.shops[2].shop).sort(), ['active', 'name', 'slug'])

    const text = view.markup
    for (const expected of [
      '4 items in your cart changed. Review them before checkout.',
      'Price changed from Rs\u00a01,299 to Rs\u00a01,399',
      'Only 1 left',
      'Sold out',
      'No longer available',
      'Accept new price',
      'Change quantity to 1',
      // A sold-out or unavailable line shows its quantity and offers no change.
      'Quantity: 2',
      'Quantity: 1',
    ]) {
      assert.include(text, expected)
    }
    // The summary links to each flagged line, and each line is there to be linked to.
    for (const entry of cart.shops) {
      for (const line of entry.items) {
        assert.include(text, `href="#cart-line-${line.id}"`)
        assert.include(text, `id="cart-line-${line.id}"`)
      }
    }
    // Remove is on each of the four lines.
    assert.lengthOf(text.match(/>Remove<\/button>/g) ?? [], 4)
    // Checkout stays enabled but asks first: a button that opens the dialog, not a link.
    assert.match(text, /<button[^>]*>Checkout<\/button>/)
    assert.notInclude(text, 'href="/checkout"')
  })

  test('T-UI-052 a price that went down is flagged the same way, and the new price is the line price', async ({
    assert,
  }) => {
    const { wm } = await tee()
    const client = await visitor()
    assert.equal(await statusOf(add(client, wm, 1)), 200)
    await db.from('product_variants').where('id', wm).update({ price_minor: 119900 })
    const view = await html(client, '/cart')
    assert.include(view.markup, 'Price changed from Rs\u00a01,299 to Rs\u00a01,199')
    assert.include(view.markup, '1 item in your cart changed. Review it before checkout.')
    assert.deepEqual(cartOf(view.page).items_subtotal, npr(119900))
  })

  test('T-UI-052 the empty cart shows the empty state for a guest, and makes no cart and sets no cookie', async ({
    assert,
  }) => {
    const client = await visitor()
    const before = await cartCount()
    const view = await html(client, '/cart')
    assert.equal(view.status, 200)
    assert.deepEqual(cartOf(view.page), {
      version: 0,
      item_count: 0,
      shops: [],
      items_subtotal: npr(0),
      notices: [],
    })
    assert.include(view.markup, 'Your cart is empty')
    assert.match(view.markup, /<a[^>]*href="\/"[^>]*>Keep shopping<\/a>/)
    assert.notInclude(view.markup, 'Order summary')
    assert.notMatch(view.markup, />Checkout<\/(a|button)>/)
    assert.lengthOf(cartCookies(view), 0)

    // A cookie that names no cart reads the same: nothing is made, set or cleared.
    const made = await html(client, '/cart', cartCookieHeader(client, newGuestToken()))
    assert.equal(made.status, 200)
    assert.equal(cartOf(made.page).version, 0)
    assert.lengthOf(cartCookies(made), 0)
    assert.equal(await cartCount(), before)
  })

  test('T-UI-052 the empty cart shows the empty state for a signed-in user without a cart', async ({
    assert,
  }) => {
    const { user, client } = await customer()
    const view = await html(client, '/cart')
    assert.equal(view.status, 200)
    assert.equal(cartOf(view.page).item_count, 0)
    assert.include(view.markup, 'Your cart is empty')
    assert.include(view.markup, 'Cart, 0 items')
    const carts = await db.from('carts').where('user_id', user.id)
    assert.lengthOf(carts, 0)
  })

  test('T-UI-052 the sign-in merge notices show once on the cart page, whatever page was read first [AC-J03-02]', async ({
    assert,
  }) => {
    const a = await tee()
    const { user, client: owner } = await customer()
    assert.equal(await statusOf(add(owner, a.wm, 8)), 200)
    assert.equal(await statusOf(add(owner, a.bm, 1)), 200)
    const shopper = await visitor()
    assert.equal(await statusOf(add(shopper, a.wm, 3)), 200)
    tokenOf(shopper)
    signIns.push({ email: user.email, ip: shopper.ip })
    const login = await postJson(shopper, LOG_IN_PATH, {
      email: user.email,
      password: FACTORY_PASSWORD,
    })
    assert.equal(login.status, 200, login.text)

    // The header's count on another page neither shows nor uses up the notice.
    const home = await countOn(shopper, '/')
    assert.deepEqual(home, { status: 200, count: 11 })

    const first = await html(shopper, '/cart')
    assert.equal(first.status, 200)
    const cart = cartOf(first.page)
    assert.equal(cart.item_count, 11)
    const capped = cart.shops[0].items.find((line) => line.variant_id === a.wm)!
    assert.deepEqual(
      cart.notices.filter((notice) => notice.kind === 'merge_capped'),
      [
        {
          kind: 'merge_capped',
          cart_item_id: capped.id,
          previous_unit_price: null,
          available: null,
        },
      ]
    )
    assert.include(
      first.markup,
      `${TEE}, White, M was limited to 10 per order when your carts were combined.`
    )
    assert.include(first.markup, 'Dismiss')
    // A merge notice is information: it flags nothing and Checkout is a link.
    assert.notInclude(first.markup, 'in your cart changed')
    assert.match(first.markup, /<a[^>]*href="\/checkout"[^>]*>Checkout<\/a>/)

    // The next visit has none: shown once.
    const second = await html(shopper, '/cart')
    assert.deepEqual(
      cartOf(second.page).notices.filter((notice) => notice.kind === 'merge_capped'),
      []
    )
    assert.notInclude(second.markup, 'when your carts were combined')
  })
})

test.group('T-UI-072 the chat link of the cart page', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(chatSwitchedOn)
  group.each.teardown(forgetMade)

  test('T-UI-072 /cart shows a chat link under Checkout for each active shop, none for a suspended shop and none while chat is off', async ({
    assert,
  }) => {
    const first = await tee()
    const second = await world()
    const plain = await publishedPlain(second, { priceMinor: 50000, onHand: 5 })
    const client = await visitor()
    assert.equal(await statusOf(add(client, first.wm, 1)), 200)
    assert.equal(await statusOf(add(client, plain.variants.get('PL')!, 1)), 200)
    // The link up to the end of its button, so "Shop 1" is not "Shop 10".
    const link = (name: string) => `Chat with ${name}<`

    // On, both shops active: a link for each, after the Checkout link.
    const both = await html(client, '/cart')
    assert.equal(both.status, 200)
    for (const name of [first.w.shop.name, second.shop.name]) {
      assert.equal(both.markup.split(link(name)).length - 1, 1, name)
      assert.isAbove(both.markup.indexOf(link(name)), both.markup.indexOf('href="/checkout"'))
    }

    // One shop suspended: its link goes, the other stays.
    await setShopStatus(second.shop.shopId, 'suspended')
    const mixed = await html(client, '/cart')
    assert.include(mixed.markup, link(first.w.shop.name))
    assert.notInclude(mixed.markup, link(second.shop.name))

    // Chat off: no link, and no list of links in the summary either.
    await setSetting('chat_enabled', false)
    resetChatEnabledCache()
    const off = await html(client, '/cart')
    assert.equal(off.status, 200)
    assert.notInclude(off.markup, 'Chat with ')
  })
})

test.group('T-UI-052 the cart count of the header', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.teardown(forgetMade)

  const STOREFRONT = ['/', '/men', '/c/t-shirts', '/search', '/cart']

  test('T-UI-052 cart_count is 0 without a cart and the sum of the quantities with one, on every storefront page [AC-J02-05]', async ({
    assert,
  }) => {
    const { made, wm, bm } = await tee()
    const client = await visitor()
    for (const path of [...STOREFRONT, teePath(made.publicId)]) {
      assert.deepEqual(await countOn(client, path), { status: 200, count: 0 }, path)
    }
    assert.equal(await statusOf(add(client, wm, 2)), 200)
    assert.equal(await statusOf(add(client, bm, 1)), 200)
    tokenOf(client)
    for (const path of [...STOREFRONT, teePath(made.publicId)]) {
      assert.deepEqual(await countOn(client, path), { status: 200, count: 3 }, path)
    }
  })

  test('T-UI-052 a signed-in user is counted by the user, and the guest cookie they still hold is ignored', async ({
    assert,
  }) => {
    const { wm, bm } = await tee()
    const { client: member } = await customer()
    assert.equal(await statusOf(add(member, wm, 4)), 200)
    const shopper = await visitor()
    assert.equal(await statusOf(add(shopper, bm, 2)), 200)
    const token = tokenOf(shopper)!
    assert.deepEqual(await countOn(shopper, '/'), { status: 200, count: 2 })
    assert.deepEqual(await countOn(member, '/'), { status: 200, count: 4 })
    assert.deepEqual(await countOn(member, '/', cartCookieHeader(member, token)), {
      status: 200,
      count: 4,
    })
  })

  test('T-UI-052 reading the count makes no cart and sets or clears no cookie', async ({
    assert,
  }) => {
    const { made } = await tee()
    const client = await visitor()
    const before = await cartCount()
    const headers: Record<string, string>[] = [
      {},
      // A well-formed token that names no cart, and values that are not tokens at all.
      cartCookieHeader(client, newGuestToken()),
      cartCookieHeader(client, 'not-a-token'),
      cartCookieHeader(client, 'a'.repeat(43)),
    ]
    for (const header of headers) {
      for (const path of ['/', '/men', teePath(made.publicId), '/cart']) {
        const view = await html(client, path, header)
        assert.equal(view.status, 200, path)
        assert.equal(view.page?.props.cart_count, 0, path)
        assert.lengthOf(cartCookies(view), 0, path)
      }
    }
    assert.equal(await cartCount(), before)
  })

  test('T-UI-052 the seller pages do not read the count: it is 0 there while the cart holds items', async ({
    assert,
  }) => {
    const { wm } = await tee()
    const shop = await createOwnerShop()
    users.push(shop.ownerId)
    const ip = randomIPv4()
    networks.push(clientNetwork(ip))
    const owner: Guest = { browser: await signIn(shop.ownerId), ip }
    assert.equal(await statusOf(add(owner, wm, 3)), 200)
    assert.deepEqual(await countOn(owner, '/'), { status: 200, count: 3 })

    const path = `/seller/${shop.slug}`
    await owner.browser.open(path)
    const props = await owner.browser.props(path)
    assert.equal(props.cart_count, 0)
    // The user's other pages still read it.
    assert.deepEqual(await countOn(owner, '/cart'), { status: 200, count: 3 })
  })

  test('T-UI-052 only the seller and admin pages skip the count, by whole path segment', ({
    assert,
  }) => {
    for (const path of [
      '/seller',
      '/seller/shop',
      '/seller/shop/products',
      '/admin',
      '/admin/logistics',
    ]) {
      assert.isFalse(readsCartCount(path), path)
    }
    for (const path of [
      '/',
      '/men',
      '/cart',
      '/p/tee-abcd2345',
      '/account',
      '/login',
      '/sellers',
      '/administrators',
    ]) {
      assert.isTrue(readsCartCount(path), path)
    }
  })

  test('T-UI-052 a failed read gives 0, is logged by class and SQLSTATE only, and a guest without a cookie reads nothing', async ({
    assert,
  }) => {
    const token = newGuestToken()
    const logged: Record<string, unknown>[] = []
    const context = (url: string, cookie: string | undefined) =>
      ({
        request: { url: () => url, plainCookie: () => cookie },
        logger: { error: (fields: Record<string, unknown>) => logged.push(fields) },
      }) as unknown as HttpContext

    // Every read fails, as with a broken database; the message could quote a value or an address.
    const own = Object.hasOwn(db, 'connection')
    const original = db.connection
    let reads = 0
    db.connection = (() => {
      reads += 1
      throw Object.assign(new Error('could not connect to 10.0.0.7 as app'), { code: '57P01' })
    }) as typeof db.connection
    try {
      assert.equal(await cartCountProp(context('/', token)), 0)
      assert.equal(reads, 1)
      assert.deepEqual(logged, [
        { event: 'inertia.cart_count_failed', error_class: 'Error', sql_state: '57P01' },
      ])
      assert.notInclude(JSON.stringify(logged), '10.0.0.7')
      // No cookie, and a page that does not show the header: no read at all.
      assert.equal(await cartCountProp(context('/', undefined)), 0)
      assert.equal(await cartCountProp(context('/seller/some-shop', token)), 0)
      assert.equal(reads, 1)
      assert.lengthOf(logged, 1)
    } finally {
      if (own) db.connection = original
      else Reflect.deleteProperty(db, 'connection')
    }
  })
})

test.group('T-UI-052 the cart link in the header', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.teardown(forgetMade)

  test('T-UI-052 every storefront page has the cart link with the count in its name, after the account part, and no hidden class [AC-J03-07, RF-28]', async ({
    assert,
  }) => {
    const { wm } = await tee()
    const client = await visitor()
    for (const path of ['/', '/men', '/c/t-shirts', '/search', '/cart']) {
      const empty = await html(client, path)
      const header = headerOf(empty.markup)
      const link = cartLinkOf(empty.markup)
      assert.isNotNull(link, path)
      // Visible at every width: neither this link nor anything around it in the header is `hidden`.
      assert.notMatch(link!, /class="[^"]*\bhidden\b/, path)
      // A 44 px target on phones and 40 px from `lg` (08 §6.4; redesign 2).
      assert.include(link!, 'size-11', path)
      assert.include(link!, 'lg:size-10', path)
      assert.include(header, 'Cart, 0 items', path)
      assert.isAbove(header.indexOf('href="/cart"'), header.indexOf('>Sign in</a>'), path)
    }
    assert.equal(await statusOf(add(client, wm, 3)), 200)
    tokenOf(client)
    const view = await html(client, '/')
    const header = headerOf(view.markup)
    assert.include(header, 'Cart, 3 items')
    // The digit beside the icon is for the eye; the name carries the count once.
    assert.match(
      header,
      /<span aria-hidden="true" class="[^"]*bg-primary[^"]*tabular-nums[^"]*">3<\/span>/
    )
    assert.include(header, '<span class="sr-only">Cart, 3 items</span>')
    // The current page is marked.
    const onCart = await html(client, '/cart')
    assert.include(cartLinkOf(onCart.markup)!, 'aria-current="page"')
    assert.notInclude(cartLinkOf(view.markup)!, 'aria-current')
  })

  test('T-UI-052 a single item is "1 item"', async ({ assert }) => {
    const { wm } = await tee()
    const client = await visitor()
    assert.equal(await statusOf(add(client, wm, 1)), 200)
    tokenOf(client)
    const view = await html(client, '/')
    assert.include(headerOf(view.markup), 'Cart, 1 item<')
  })

  test('T-UI-052 the sign-in pages keep their own header, without the cart link', async ({
    assert,
  }) => {
    const client = await visitor()
    const view = await html(client, '/login')
    assert.notInclude(view.markup, 'href="/cart"')
  })
})
