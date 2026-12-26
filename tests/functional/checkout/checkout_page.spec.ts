import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import db from '@adonisjs/lucid/services/db'
import { appUrl } from '#config/storefront'
import { recentPlacedOrder } from '#modules/orders/queries'
import { resetChatEnabledCache } from '#modules/platform/settings'
import { LEGAL_DOCUMENTS, LEGAL_DOCUMENT_SLUGS } from '#modules/platform/legal_documents'
import { legalDocumentLinkJson } from '#transformers/legal_document_transformer'
import { testBrowser } from '#tests/support/browser'
import { world } from '#tests/support/catalog'
import {
  ITEMS,
  PHONE,
  PLACE,
  addLine,
  call,
  cartCookies,
  cartOfToken,
  cartOfUser,
  customer,
  forgetMade,
  guestPlaceBody,
  placeBody,
  savedAddress,
  setSetting,
  tee,
  tokenOf,
  visitor,
} from '#tests/support/checkout'
import { key } from '#tests/support/courier_http'
import type { Guest } from '#tests/support/identity'
import { useJobBoss } from '#tests/support/jobs'
import { chatSwitchedOn } from '#tests/support/live'
import {
  insertGuestOrder,
  insertLocation,
  insertOrder,
  orderValues,
} from '#tests/support/schema_rows'
import { setShopStatus } from '#tests/support/shops'
import { publishedPlain } from '#tests/support/storefront_products'

/*
 * The checkout page `/checkout` (docs/08 §2.2, §3.1, §11.6; 02 J-05 "Empty" row,
 * AC-J05-14; 01 AC-FR-CHK-001-2, -5; 07 §3.11, §5.5; R1-S part 4g-ii). Carts are
 * made through the cart's own API (`tee`: black M with 2 to sell, white M with
 * 15; `publishedPlain`: one variant), addresses through `createAddress`; stock
 * and shop statuses are then changed on their rows. What the browser does after
 * it renders (the steps, the quote, "Place order" and its outcomes, the focus and
 * the announcements) is checked in a browser, and its rules are the unit tests of
 * T-UI-017; the quote and the order are `quoteCheckout` and `placeOrder`
 * (T-CHK-013 to T-CHK-016).
 *
 * - T-CHK-018 (new), the page for a signed-in customer with items: 200 as an
 *   Inertia visit and as server HTML, never stored (`private, no-store`) and
 *   `noindex`, with the `cart`, an `account` that holds exactly `email_verified`
 *   and `has_phone`, the account's `addresses` (the phone as its last four
 *   digits only, and no full phone anywhere in the props), the `provinces` of the
 *   cascade, the `return_policies` of the shops in the cart, the
 *   `legal_documents` the sign-up page links, and no quote.
 * - T-CHK-018, the guest with a cart cookie: 200, `account` null, no addresses,
 *   the same provinces and documents, and the return policy of the shop in the
 *   cart; the page makes no cart and sets no cookie.
 * - T-CHK-018, the return policies: one entry for each shop in the cart, the text
 *   the shop wrote (a line break kept), and none for a shop that is not in it.
 * - T-CHK-018, the page redirects to `/cart`: a guest without a cart cookie, a
 *   signed-in user without a cart, an empty cart, a cart whose every line is sold
 *   out, and one whose every line is unavailable; a cart with one buyable line
 *   among the unbuyable does not.
 * - T-CHK-018, the account: no mobile number is `has_phone` false, a
 *   `pending_verification` account is `email_verified` false.
 * - T-CHK-018, two customers: each page holds only that customer's addresses
 *   [T-SEC-001, T-SEC-036].
 * - T-CHK-019 (new, R1-S part 4g-iii-a), the page's own recovery (02 J-05 Recovery
 *   row, AC-J05-12; 08 §11.4): `placed_order`, the caller's newest order of the
 *   last 72 hours as `number`, `placed_at` and `grand_total` and nothing else.
 *   A signed-in customer whose cart an order just converted gets the page (200,
 *   not the redirect) with that order, as server HTML, as an Inertia visit and
 *   as the partial reload the browser asks for; an order older than 72 hours
 *   gives the redirect, one inside the window the page, and the newest order
 *   wins; a customer with items again gets the recent order as a prop and the
 *   cart with it; a guest whose session lists the order gets it after placing,
 *   and a browser that did not place it gets the redirect; another customer's
 *   order, a guest's order for an account and an account's order for a guest
 *   never appear. A partial reload of the page is never redirected, as the
 *   order check needs: with an empty cart and no recent order it answers 200,
 *   `placed_order` null and the empty cart, while a full visit still goes to
 *   `/cart`. `recentPlacedOrder` itself: a guest's list finds only orders
 *   with no account, the newest in the window, and no list is no order.
 *
 * The limiter store commits on its own connection, so each test deletes the keys
 * it made (docs/10 §3.3).
 */
type Page = { component: string; props: Record<string, unknown> }
type Money = { amount_minor: number; currency: string }
type AddressProps = {
  id: string
  label: string | null
  recipient_name: string
  recipient_phone_last4: string
  district_name: string
  is_default: boolean
}
type CartProps = {
  version: number
  item_count: number
  shops: {
    shop: { slug: string; name: string; active: boolean }
    items: { id: string }[]
    items_subtotal: Money
  }[]
}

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

// The status alone of a first visit.
async function htmlStatus(client: Guest, path: string) {
  const view = await html(client, path)
  return view.status
}

// How many carts the database holds.
async function cartCount() {
  const row = await db.from('carts').count('* as total').first()
  return Number(row?.total ?? 0)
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

// The page as the browser's partial reload gets it: one prop of the checkout page, by name.
async function partialVisit(client: Guest, path: string, only: string) {
  const response = await client.browser.request(path, {
    headers: {
      'X-Inertia': 'true',
      'X-Inertia-Version': await versionOfBuild(),
      'X-Inertia-Partial-Component': 'storefront/checkout',
      'X-Inertia-Partial-Data': only,
      'X-Forwarded-For': client.ip,
    },
  })
  return {
    status: response.status,
    headers: response.headers,
    page: (await response.json()) as Page,
  }
}

const PATH = '/checkout'
const cacheControl = (response: { headers: Headers }) => response.headers.get('cache-control')
const propsOf = (page: Page | null) => page!.props
const addressesOf = (page: Page | null) => propsOf(page).addresses as AddressProps[]
const accountOf = (page: Page | null) => propsOf(page).account

const legalLinks = () =>
  LEGAL_DOCUMENT_SLUGS.map((slug) => legalDocumentLinkJson(slug, LEGAL_DOCUMENTS[slug]))

// The district the tests deliver to (Kathmandu, 306), as the address book names it.
async function kathmandu() {
  const district = await db.from('districts').where('code', '306').firstOrFail()
  return district.name_en as string
}

// The return policy text a shop holds, which the product page shows with the shop.
async function returnPolicyOf(shopId: string) {
  const row = await db.from('shops').where('id', shopId).firstOrFail()
  return row.return_policy_text as string
}

// A signed-in customer with black M twice and white M once in the cart, and one saved address.
async function userWithCart(options: Parameters<typeof customer>[0] = {}) {
  const t = await tee()
  const { user, client } = await customer(options)
  const bmLine = await addLine(client, t.bm, 2)
  const wmLine = await addLine(client, t.wm, 1)
  return { ...t, user, client, bmLine, wmLine }
}

// Whether the response sends the browser to the cart, and the headers a refusal still carries.
function assertRedirectsToCart(
  assert: Assert,
  view: { status: number; headers: Headers },
  label: string
) {
  assert.equal(view.status, 302, label)
  assert.equal(view.headers.get('location'), '/cart', label)
  assert.equal(cacheControl(view), 'private, no-store', label)
  assert.equal(view.headers.get('x-robots-tag'), 'noindex', label)
}

test.group('T-CHK-018 the checkout page', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.teardown(forgetMade)

  test('T-CHK-018 a signed-in customer reads the page as server HTML and as an Inertia visit: the cart, the account facts, the addresses, the provinces and the documents, never stored and noindex [AC-J05-01, T-SEC-036]', async ({
    assert,
  }) => {
    const s = await userWithCart()
    const addressId = await savedAddress(s.client)
    const district = await kathmandu()

    const view = await html(s.client, PATH)
    assert.equal(view.status, 200)
    assert.equal(view.page?.component, 'storefront/checkout')
    assert.equal(cacheControl(view), 'private, no-store')
    assert.equal(view.headers.get('x-robots-tag'), 'noindex')
    assert.include(view.markup, 'name="robots" content="noindex"')
    assert.deepEqual(propsOf(view.page).seo, { canonical: `${appUrl}${PATH}` })
    // T-IAM-116: no outside service is configured here, so the form offers none.
    assert.deepEqual(propsOf(view.page).location_services, {
      lookup: false,
      search: false,
      map_tiles: null,
    })

    // The cart is the cart page's: the lines grouped by shop, with the version the quote will echo.
    const cart = propsOf(view.page).cart as CartProps
    assert.equal(cart.item_count, 3)
    assert.isAbove(cart.version, 0)
    assert.lengthOf(cart.shops, 1)
    assert.sameMembers(
      cart.shops[0].items.map((item) => item.id),
      [s.bmLine, s.wmLine]
    )
    assert.deepEqual(cart.shops[0].items_subtotal, { amount_minor: 389700, currency: 'NPR' })

    // Exactly these facts, the phone as its last four digits, and nothing else of the account.
    const user = await db.from('users').where('id', s.user.id).firstOrFail()
    assert.deepEqual(accountOf(view.page), {
      email_verified: true,
      has_phone: true,
      full_name: user.full_name,
      phone_last4: user.phone_last4,
    })

    // The address book as `/account/addresses` has it: the phone is its last four digits only.
    const [address] = addressesOf(view.page)
    assert.lengthOf(addressesOf(view.page), 1)
    assert.equal(address.id, addressId)
    assert.equal(address.recipient_name, 'Sita Shrestha')
    assert.equal(address.recipient_phone_last4, '4567')
    assert.equal(address.district_name, district)
    assert.isTrue(address.is_default)
    assert.notProperty(address, 'recipient_phone')

    const provinces = propsOf(view.page).provinces as { code: string; name: string }[]
    assert.isAbove(provinces.length, 0)
    assert.deepEqual(Object.keys(provinces[0]).sort(), ['code', 'name'])
    assert.deepEqual(propsOf(view.page).legal_documents, legalLinks())
    // The shop's return policy, by shop slug, for the review's "Returns".
    assert.deepEqual(propsOf(view.page).return_policies, {
      [s.w.shop.slug]: await returnPolicyOf(s.w.shop.shopId),
    })
    // The page asks for the quote after it renders, so none is in the props.
    assert.notProperty(propsOf(view.page), 'quote')

    // No full phone number, the address's or the account's, is in the page's data or its markup.
    const printed = JSON.stringify(view.page!.props)
    for (const phone of [PHONE, '+9779841234567', '9812345678', '+9779812345678']) {
      assert.notInclude(printed, phone)
      assert.notInclude(view.markup, phone)
    }

    // The same page as a client-side visit.
    const visited = await visit(s.client, PATH)
    assert.equal(visited.status, 200)
    assert.equal(visited.page.component, 'storefront/checkout')
    assert.equal(cacheControl(visited), 'private, no-store')
    assert.equal(visited.headers.get('x-robots-tag'), 'noindex')
    assert.deepEqual(visited.page.props.cart, cart)
    assert.deepEqual(visited.page.props.account, accountOf(view.page))
    assert.deepEqual(visited.page.props.addresses, addressesOf(view.page))
    assert.deepEqual(visited.page.props.provinces, provinces)
    assert.deepEqual(visited.page.props.legal_documents, legalLinks())
    assert.deepEqual(visited.page.props.return_policies, propsOf(view.page).return_policies)
  })

  test('T-CHK-018 a guest with a cart cookie reads the page: no account, no addresses, and no cart made or cookie set [AC-FR-CHK-001-5]', async ({
    assert,
  }) => {
    const t = await tee()
    const client = await visitor()
    await addLine(client, t.bm, 1)
    tokenOf(client)
    const carts = await cartCount()

    const view = await html(client, PATH)
    assert.equal(view.status, 200)
    assert.equal(view.page?.component, 'storefront/checkout')
    assert.equal(cacheControl(view), 'private, no-store')
    assert.equal(view.headers.get('x-robots-tag'), 'noindex')
    assert.isNull(accountOf(view.page))
    assert.deepEqual(addressesOf(view.page), [])
    assert.equal((propsOf(view.page).cart as CartProps).item_count, 1)
    assert.isAbove((propsOf(view.page).provinces as unknown[]).length, 0)
    assert.deepEqual(propsOf(view.page).legal_documents, legalLinks())
    assert.deepEqual(propsOf(view.page).return_policies, {
      [t.w.shop.slug]: await returnPolicyOf(t.w.shop.shopId),
    })
    assert.notProperty(propsOf(view.page), 'quote')
    assert.lengthOf(cartCookies(view), 0)
    assert.equal(await cartCount(), carts)

    const visited = await visit(client, PATH)
    assert.equal(visited.status, 200)
    assert.isNull(visited.page.props.account)
    assert.deepEqual(visited.page.props.addresses, [])
    assert.deepEqual(visited.page.props.return_policies, propsOf(view.page).return_policies)
  })

  test('T-CHK-018 a caller with nothing to check out is sent to /cart: no cookie, no cart, an empty cart [AC-J05-01 "Empty"]', async ({
    assert,
  }) => {
    const stranger = await visitor()
    assertRedirectsToCart(assert, await html(stranger, PATH), 'a guest without a cart cookie')
    // An Inertia visit gets the same answer: a redirect, not a page.
    const asked = await stranger.browser.request(PATH, {
      headers: {
        'X-Inertia': 'true',
        'X-Inertia-Version': await versionOfBuild(),
        'X-Forwarded-For': stranger.ip,
      },
    })
    assert.equal(asked.status, 302)
    assert.equal(asked.headers.get('location'), '/cart')

    const noCart = await customer()
    assertRedirectsToCart(assert, await html(noCart.client, PATH), 'a user without a cart')

    const s = await userWithCart()
    assert.equal(await htmlStatus(s.client, PATH), 200)
    for (const line of [s.bmLine, s.wmLine]) {
      const removed = await call(s.client, 'DELETE', `${ITEMS}/${line}`)
      assert.equal(removed.status, 200, removed.text)
    }
    assertRedirectsToCart(assert, await html(s.client, PATH), 'an empty cart')
  })

  test('T-CHK-018 a cart whose every line is sold out, or every line unavailable, is sent to /cart; one buyable line is enough to stay [AC-J05-01 "Empty"]', async ({
    assert,
  }) => {
    // Each case has a shop of its own, so a status or a stock change reaches no other case.
    const soldOutShop = await world()
    const soldOutPlain = await publishedPlain(soldOutShop, { priceMinor: 50000, onHand: 5 })
    const soldOutVariant = soldOutPlain.variants.get('PL')!
    const soldOut = await customer()
    await addLine(soldOut.client, soldOutVariant, 1)
    assert.equal(await htmlStatus(soldOut.client, PATH), 200)
    await db.from('inventory_items').where('variant_id', soldOutVariant).update({ on_hand: 0 })
    assertRedirectsToCart(assert, await html(soldOut.client, PATH), 'every line sold out')

    // A shop that is no longer active leaves its lines unavailable.
    const closedShop = await world()
    const closedPlain = await publishedPlain(closedShop, { priceMinor: 70000, onHand: 5 })
    const gone = await customer()
    await addLine(gone.client, closedPlain.variants.get('PL')!, 1)
    assert.equal(await htmlStatus(gone.client, PATH), 200)
    await setShopStatus(closedShop.shop.shopId, 'suspended')
    assertRedirectsToCart(assert, await html(gone.client, PATH), 'every line unavailable')

    // A sold-out line beside a line that can be bought: the page renders, and `/cart` says which is which.
    const otherShop = await world()
    const otherPlain = await publishedPlain(otherShop, { priceMinor: 50000, onHand: 5 })
    const otherVariant = otherPlain.variants.get('PL')!
    const t = await tee()
    const mixed = await customer()
    await addLine(mixed.client, otherVariant, 1)
    await addLine(mixed.client, t.wm, 1)
    await db.from('inventory_items').where('variant_id', otherVariant).update({ on_hand: 0 })
    const view = await html(mixed.client, PATH)
    assert.equal(view.status, 200)
    assert.equal(view.page?.component, 'storefront/checkout')
    assert.equal((propsOf(view.page).cart as CartProps).item_count, 2)
  })

  test('T-CHK-018 the return policies hold the text of each shop in the cart, a line break kept, and of no other shop [AC-J05-01, 02 J-05 step 4]', async ({
    assert,
  }) => {
    const first = await tee()
    const second = await world()
    const plain = await publishedPlain(second, { priceMinor: 50000, onHand: 5 })
    const elsewhere = await world()
    const written = {
      first: 'Exchange within 3 days.\nNo refunds on sale items.',
      second: 'Returns within 7 days, unworn and with tags.',
      elsewhere: 'This shop is not in the cart.',
    }
    for (const [shop, text] of [
      [first.w.shop, written.first],
      [second.shop, written.second],
      [elsewhere.shop, written.elsewhere],
    ] as const) {
      await db.from('shops').where('id', shop.shopId).update({ return_policy_text: text })
    }

    const user = await customer()
    await addLine(user.client, first.bm, 1)
    await addLine(user.client, plain.variants.get('PL')!, 1)
    const signedIn = await html(user.client, PATH)
    assert.equal(signedIn.status, 200)
    assert.deepEqual(propsOf(signedIn.page).return_policies, {
      [first.w.shop.slug]: written.first,
      [second.shop.slug]: written.second,
    })
    assert.notProperty(propsOf(signedIn.page).return_policies as object, elsewhere.shop.slug)

    // A guest with the same shop in the cart reads the same text.
    const stranger = await visitor()
    await addLine(stranger, plain.variants.get('PL')!, 1)
    tokenOf(stranger)
    const guest = await html(stranger, PATH)
    assert.equal(guest.status, 200)
    assert.deepEqual(propsOf(guest.page).return_policies, { [second.shop.slug]: written.second })
  })

  test('T-CHK-018 an account without a mobile number has has_phone false, and a pending_verification account has email_verified false [AC-FR-CHK-001-2]', async ({
    assert,
  }) => {
    const noPhone = await userWithCart({ phone: false })
    const withoutNumber = await html(noPhone.client, PATH)
    assert.equal(withoutNumber.status, 200)
    assert.include(accountOf(withoutNumber.page), {
      email_verified: true,
      has_phone: false,
      phone_last4: null,
    })

    const pending = await userWithCart({ state: 'pending_verification' })
    const unverified = await html(pending.client, PATH)
    assert.equal(unverified.status, 200)
    assert.include(accountOf(unverified.page), { email_verified: false, has_phone: true })
    // Nothing about the account's status or email is in the prop.
    assert.deepEqual(Object.keys(accountOf(unverified.page) as object).sort(), [
      'email_verified',
      'full_name',
      'has_phone',
      'phone_last4',
    ])
  })

  test("T-CHK-018 each customer's page holds only that customer's addresses [T-SEC-001, T-SEC-036]", async ({
    assert,
  }) => {
    const first = await userWithCart()
    const firstAddress = await savedAddress(first.client)
    const second = await userWithCart()
    const secondAddress = await savedAddress(second.client, {
      label: 'Office',
      recipient_name: 'Ram Thapa',
      area_tole: 'Baneshwor',
    })

    const firstView = await html(first.client, PATH)
    const secondView = await html(second.client, PATH)
    assert.deepEqual(
      addressesOf(firstView.page).map((address) => address.id),
      [firstAddress]
    )
    assert.deepEqual(
      addressesOf(secondView.page).map((address) => address.id),
      [secondAddress]
    )
    const printedFirst = JSON.stringify(firstView.page!.props)
    const printedSecond = JSON.stringify(secondView.page!.props)
    for (const foreign of [secondAddress, 'Ram Thapa', 'Baneshwor']) {
      assert.notInclude(printedFirst, foreign)
      assert.notInclude(firstView.markup, foreign)
    }
    for (const foreign of [firstAddress, 'Sita Shrestha', 'Thamel']) {
      assert.notInclude(printedSecond, foreign)
      assert.notInclude(secondView.markup, foreign)
    }
    // A signed-in customer's own carts differ too, so neither page shows the other's lines.
    assert.notDeepEqual(propsOf(firstView.page).cart, propsOf(secondView.page).cart)
  })
})

// What `userWithCart` puts in the cart, priced for Kathmandu: 3 x 129900 plus the valley's fee of 10000.
const TOTAL = 399700
const HOUR_MS = 60 * 60 * 1000

type PlacedOrderProps = { number: string; placed_at: string; grand_total: Money }
const placedOrderOf = (page: Page | null) => propsOf(page).placed_order as PlacedOrderProps | null
const hoursAgo = (hours: number) => new Date(Date.now() - hours * HOUR_MS)

const place = (client: Guest, body: unknown) =>
  call(client, 'POST', PLACE, body, { 'Idempotency-Key': key() })

// A signed-in customer's order, placed through the real `placeOrder`: its number.
async function placeAsUser(s: Awaited<ReturnType<typeof userWithCart>>) {
  const addressId = await savedAddress(s.client)
  const cart = await cartOfUser(s.user.id)
  const response = await place(s.client, placeBody(addressId, TOTAL, cart.version))
  if (response.status !== 201) throw new Error(`placeOrder answered ${response.status}`)
  return response.body.data.number as string
}

// A guest who fills a cart and places it: the browser and the order's number.
async function guestPlaces() {
  const t = await tee()
  const client = await visitor()
  await addLine(client, t.bm, 2)
  await addLine(client, t.wm, 1)
  const { token } = tokenOf(client)
  const cart = await cartOfToken(token)
  const response = await place(client, guestPlaceBody(TOTAL, cart.version))
  if (response.status !== 201) throw new Error(`placeOrder answered ${response.status}`)
  return { t, client, number: response.body.data.number as string }
}

test.group('T-UI-072 the chat link of the checkout page', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(chatSwitchedOn)
  group.each.teardown(forgetMade)

  // The link as the page words it, up to the end of its button (so "Shop 1" is not "Shop 10"); the
  // phone's summary and the desktop's both carry it.
  const count = (markup: string, name: string) => markup.split(`Chat with ${name}<`).length - 1

  test('T-UI-072 the delivery step shows a chat link under the summary for each active shop, never for a suspended shop, and none while chat is off', async ({
    assert,
  }) => {
    const first = await tee()
    const second = await world()
    const plain = await publishedPlain(second, { priceMinor: 50000, onHand: 5 })
    const guest = await visitor()
    await addLine(guest, first.bm, 1)
    await addLine(guest, plain.variants.get('PL')!, 1)
    tokenOf(guest)

    // A guest is on step 1. Each shop has its link in the summary below `lg` and in the one from it.
    const open = await html(guest, PATH)
    assert.equal(open.status, 200)
    const takingChats = (view: typeof open) =>
      Object.fromEntries(
        (propsOf(view.page).cart as CartProps).shops.map((entry) => [
          entry.shop.slug,
          entry.shop.active,
        ])
      )
    assert.deepEqual(takingChats(open), {
      [first.w.shop.slug]: true,
      [second.shop.slug]: true,
    })
    assert.equal(count(open.markup, first.w.shop.name), 2)
    assert.equal(count(open.markup, second.shop.name), 2)

    // One shop suspended: its line is unavailable, the page still opens, and its link is gone.
    await setShopStatus(second.shop.shopId, 'suspended')
    const mixed = await html(guest, PATH)
    assert.equal(mixed.status, 200)
    assert.deepEqual(takingChats(mixed), {
      [first.w.shop.slug]: true,
      [second.shop.slug]: false,
    })
    // A guest is told only that: never the word of the shop's status (07 §4.4). The words are
    // looked for in what the page holds about its shops: the cart, the policies, no order, no account.
    const props = propsOf(mixed.page)
    assert.notMatch(
      JSON.stringify([props.cart, props.return_policies, props.placed_order, props.account]),
      /suspended|closed|pending_review|rejected/
    )
    for (const entry of (props.cart as CartProps).shops) {
      assert.sameMembers(Object.keys(entry.shop), ['slug', 'name', 'active'])
    }
    assert.equal(count(mixed.markup, first.w.shop.name), 2)
    assert.equal(count(mixed.markup, second.shop.name), 0)

    // Chat off: no link at all.
    await setSetting('chat_enabled', false)
    resetChatEnabledCache()
    const off = await html(guest, PATH)
    assert.equal(off.status, 200)
    assert.notInclude(off.markup, 'Chat with ')
  })

  test('T-UI-072 the review step has no chat link, whatever the switch and the shop', async ({
    assert,
  }) => {
    // With no saved address the customer is on step 1 and the link is there.
    const s = await userWithCart()
    const delivery = await html(s.client, PATH)
    assert.equal(delivery.status, 200)
    assert.equal(count(delivery.markup, s.w.shop.name), 2)

    // With one the page opens on the review (08 §11.4), where there is none.
    await savedAddress(s.client)
    const review = await html(s.client, PATH)
    assert.equal(review.status, 200)
    assert.isTrue((propsOf(review.page).cart as CartProps).shops[0].shop.active)
    assert.notInclude(review.markup, 'Chat with ')
  })
})

test.group('T-CHK-019 the checkout page after an order was placed', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.teardown(forgetMade)

  test('T-CHK-019 a signed-in customer whose cart an order just converted gets the page, with that order as placed_order, as HTML, as a visit and as the partial reload [AC-J05-12]', async ({
    assert,
  }) => {
    const s = await userWithCart()
    // Before the order there is none, and the page is the checkout.
    const before = await html(s.client, PATH)
    assert.equal(before.status, 200)
    assert.isNull(placedOrderOf(before.page))

    const number = await placeAsUser(s)
    const row = await db.from('orders').where('number', number).firstOrFail()
    const expected = {
      number,
      placed_at: new Date(row.placed_at).toISOString(),
      grand_total: { amount_minor: TOTAL, currency: 'NPR' },
    }

    const view = await html(s.client, PATH)
    assert.equal(view.status, 200, 'the empty cart of an order just placed is not a redirect')
    assert.equal(view.page?.component, 'storefront/checkout')
    assert.equal(cacheControl(view), 'private, no-store')
    assert.equal(view.headers.get('x-robots-tag'), 'noindex')
    assert.deepEqual(placedOrderOf(view.page), expected)
    // Exactly the number, the time and the total: no address, no lines, no contact.
    assert.deepEqual(Object.keys(placedOrderOf(view.page)!).sort(), [
      'grand_total',
      'number',
      'placed_at',
    ])
    assert.equal((propsOf(view.page).cart as CartProps).item_count, 0)
    // The server's markup already says so, before any script runs.
    assert.include(view.markup, `Your order ${number} was placed.`)

    const visited = await visit(s.client, PATH)
    assert.equal(visited.status, 200)
    assert.deepEqual(visited.page.props.placed_order, expected)

    // The partial reload the browser asks for when an answer was lost: that prop alone.
    const partial = await partialVisit(s.client, PATH, 'placed_order')
    assert.equal(partial.status, 200)
    assert.equal(partial.page.component, 'storefront/checkout')
    assert.equal(cacheControl(partial), 'private, no-store')
    assert.deepEqual(partial.page.props.placed_order, expected)
    assert.notProperty(partial.page.props, 'cart')
    assert.notProperty(partial.page.props, 'addresses')
    assert.notProperty(partial.page.props, 'account')

    // With `cart`, as the order check asks: the converted cart has no line, which is what makes
    // the order this cart's (`cartHasNoLines`).
    const withCart = await partialVisit(s.client, PATH, 'placed_order,cart')
    assert.deepEqual(withCart.page.props.placed_order, expected)
    assert.equal((withCart.page.props.cart as CartProps).item_count, 0)
  })

  test('T-CHK-019 an order older than 72 hours is not recovered: the empty cart goes to /cart; one inside the window is, and the newest wins [AC-J05-12, A-32]', async ({
    assert,
  }) => {
    const { user, client } = await customer()
    await insertLocation()
    const insertAt = async (hours: number) => {
      const [row] = await db
        .table('orders')
        .insert(orderValues(user.id, { placed_at: hoursAgo(hours) }))
        .returning(['number'])
      return row.number as string
    }

    await insertAt(73)
    assertRedirectsToCart(assert, await html(client, PATH), 'an order placed 73 hours ago')

    const inside = await insertAt(71)
    const first = await html(client, PATH)
    assert.equal(first.status, 200, 'an order placed 71 hours ago is still recovered')
    assert.equal(placedOrderOf(first.page)?.number, inside)
    assert.equal(placedOrderOf(first.page)?.grand_total.amount_minor, 110000)

    const newest = await insertAt(2)
    const second = await html(client, PATH)
    assert.equal(second.status, 200)
    assert.equal(placedOrderOf(second.page)?.number, newest)
  })

  test('T-CHK-019 a customer who has items again still gets the recent order as a prop, with the cart; the page decides what to show [AC-J05-12]', async ({
    assert,
  }) => {
    const s = await userWithCart()
    const number = await placeAsUser(s)
    // The converted cart is gone, and one more line starts a new cart.
    await addLine(s.client, s.wm, 1)

    const view = await html(s.client, PATH)
    assert.equal(view.status, 200)
    assert.equal((propsOf(view.page).cart as CartProps).item_count, 1)
    assert.equal(placedOrderOf(view.page)?.number, number)
    assert.equal(placedOrderOf(view.page)?.grand_total.amount_minor, TOTAL)

    const partial = await partialVisit(s.client, PATH, 'placed_order')
    assert.equal(partial.status, 200)
    assert.equal((partial.page.props.placed_order as PlacedOrderProps).number, number)
  })

  test('T-CHK-019 a partial reload of the page is never redirected: with an empty cart and no recent order it answers placed_order null and the empty cart, while a full visit still goes to /cart [AC-J05-12, 08 §11.4]', async ({
    assert,
  }) => {
    // A signed-in customer with no cart and no order, and a guest with neither.
    const { client } = await customer()
    const stranger = await visitor()
    for (const [who, label] of [
      [client, 'a signed-in customer'],
      [stranger, 'a guest'],
    ] as const) {
      assertRedirectsToCart(assert, await html(who, PATH), `${label}, a full visit`)

      // What the order check asks for: 200 and the two props, `placed_order` empty and the cart too.
      const partial = await partialVisit(who, PATH, 'placed_order,cart')
      assert.equal(partial.status, 200, `${label}, the partial reload`)
      assert.equal(partial.page.component, 'storefront/checkout')
      assert.equal(cacheControl(partial), 'private, no-store')
      assert.isNull(partial.page.props.placed_order)
      assert.equal((partial.page.props.cart as CartProps).item_count, 0)
      assert.notProperty(partial.page.props, 'addresses')

      // A reload that names another page's component is no partial reload of this one: it is redirected.
      const elsewhere = await who.browser.request(PATH, {
        headers: {
          'X-Inertia': 'true',
          'X-Inertia-Version': await versionOfBuild(),
          'X-Inertia-Partial-Component': 'storefront/cart',
          'X-Inertia-Partial-Data': 'cart',
          'X-Forwarded-For': who.ip,
        },
      })
      assert.equal(elsewhere.status, 302, `${label}, a reload of another page`)
      assert.equal(elsewhere.headers.get('location'), '/cart')
    }

    // A cart that was emptied without an order: the same.
    const s = await userWithCart()
    for (const line of [s.bmLine, s.wmLine]) {
      const removed = await call(s.client, 'DELETE', `${ITEMS}/${line}`)
      assert.equal(removed.status, 200, removed.text)
    }
    assertRedirectsToCart(assert, await html(s.client, PATH), 'an emptied cart, a full visit')
    const emptied = await partialVisit(s.client, PATH, 'placed_order,cart')
    assert.equal(emptied.status, 200)
    assert.isNull(emptied.page.props.placed_order)
    assert.equal((emptied.page.props.cart as CartProps).item_count, 0)
  })

  test('T-CHK-019 a cart that has lines, none of them buyable, still goes to /cart, whatever the customer ordered lately; only an empty cart is an order placed [AC-J05-01 "Empty", AC-J05-12]', async ({
    assert,
  }) => {
    const shop = await world()
    const plain = await publishedPlain(shop, { priceMinor: 50000, onHand: 5 })
    const variant = plain.variants.get('PL')!
    const { user, client } = await customer()
    await addLine(client, variant, 1)
    await insertLocation()
    await db.table('orders').insert(orderValues(user.id, { placed_at: hoursAgo(2) }))
    // The line can be bought, so the page renders, and the recent order is only data.
    const buyable = await html(client, PATH)
    assert.equal(buyable.status, 200)
    assert.isNotNull(placedOrderOf(buyable.page))
    // Sold out, the cart has a line and nothing to buy: the cart page says why, as before.
    await db.from('inventory_items').where('variant_id', variant).update({ on_hand: 0 })
    assertRedirectsToCart(assert, await html(client, PATH), 'every line sold out, an order lately')
  })

  test('T-CHK-019 a guest whose session lists the order gets it after placing; a browser that did not place it is sent to /cart [AC-J05-12, T-SEC-001]', async ({
    assert,
  }) => {
    const { client, number } = await guestPlaces()

    const view = await html(client, PATH)
    assert.equal(view.status, 200, 'the guest who placed the order is not redirected')
    assert.equal(view.page?.component, 'storefront/checkout')
    assert.isNull(accountOf(view.page))
    assert.equal((propsOf(view.page).cart as CartProps).item_count, 0)
    const order = placedOrderOf(view.page)
    assert.equal(order?.number, number)
    assert.equal(order?.grand_total.amount_minor, TOTAL)
    assert.include(view.markup, `Your order ${number} was placed.`)
    const partial = await partialVisit(client, PATH, 'placed_order')
    assert.equal((partial.page.props.placed_order as PlacedOrderProps).number, number)

    // Another browser, which did not place it, has no cart and no order to be shown.
    const stranger = await visitor()
    assertRedirectsToCart(assert, await html(stranger, PATH), 'a browser that did not place it')
  })

  test("T-CHK-019 another customer's order never appears: not for another account, not for a guest, and a guest's order is not an account's [T-SEC-001]", async ({
    assert,
  }) => {
    const first = await userWithCart()
    const firstNumber = await placeAsUser(first)
    const guest = await guestPlaces()

    // Another customer with items: no order of theirs, so none.
    const second = await userWithCart()
    const secondView = await html(second.client, PATH)
    assert.equal(secondView.status, 200)
    assert.isNull(
      placedOrderOf(secondView.page),
      "neither the first customer's order nor the guest's"
    )
    assert.notInclude(JSON.stringify(secondView.page!.props), firstNumber)
    assert.notInclude(JSON.stringify(secondView.page!.props), guest.number)

    // A customer with no items and no order of their own is redirected, whoever else ordered.
    const third = await customer()
    assertRedirectsToCart(assert, await html(third.client, PATH), 'no order of their own')

    // A guest browser that did not place the first customer's order does not get it either.
    const stranger = await visitor()
    assertRedirectsToCart(assert, await html(stranger, PATH), "another browser's session")

    // The first customer's page holds their own order, not the guest's.
    const firstView = await html(first.client, PATH)
    assert.equal(placedOrderOf(firstView.page)?.number, firstNumber)
  })

  test("T-CHK-019 recentPlacedOrder: a guest's list finds only orders with no account, the newest in the window; no list, no order; an account finds its own [T-SEC-001, A-32]", async ({
    assert,
  }) => {
    const old = await insertGuestOrder({ placed_at: hoursAgo(73) })
    const earlier = await insertGuestOrder({ placed_at: hoursAgo(5) })
    const newest = await insertGuestOrder({ placed_at: hoursAgo(1) })
    const account = await insertOrder({ placed_at: hoursAgo(1) })
    const stranger = await insertOrder({ placed_at: hoursAgo(1) })

    // The orders of these tests are from before the channel was recorded: the marketplace's page.
    const latest = (owner: Parameters<typeof recentPlacedOrder>[0]) =>
      recentPlacedOrder(owner, { shopId: null })
    const found = await latest({
      kind: 'guest',
      numbers: [old.number, earlier.number, newest.number, account.number],
    })
    assert.equal(found?.number, newest.number)
    assert.equal(found?.grandTotalMinor, 110000)
    assert.instanceOf(found?.placedAt, Date)

    // Past the window is no order; an account's order is a miss for a guest; no list, no query.
    assert.isNull(await latest({ kind: 'guest', numbers: [old.number] }))
    assert.isNull(await latest({ kind: 'guest', numbers: [account.number] }))
    assert.isNull(await latest({ kind: 'guest', numbers: ['DN-ZZZZZZZ'] }))
    assert.isNull(await latest({ kind: 'guest', numbers: [] }))

    // An account finds its own newest order and nobody else's.
    const own = await latest({ kind: 'user', userId: account.customerUserId })
    assert.equal(own?.number, account.number)
    const other = await latest({ kind: 'user', userId: stranger.customerUserId })
    assert.equal(other?.number, stranger.number)
    assert.isNull(await latest({ kind: 'user', userId: '00000000-0000-7000-8000-000000000000' }))
  })
})
