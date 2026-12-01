import { test } from '@japa/runner'
import type { Assert } from '@japa/assert'
import db from '@adonisjs/lucid/services/db'
import { appUrl } from '#config/storefront'
import { LEGAL_DOCUMENTS, LEGAL_DOCUMENT_SLUGS } from '#modules/platform/legal_documents'
import { legalDocumentLinkJson } from '#transformers/legal_document_transformer'
import { testBrowser } from '#tests/support/browser'
import { world } from '#tests/support/catalog'
import {
  ITEMS,
  PHONE,
  addLine,
  call,
  cartCookies,
  customer,
  forgetMade,
  savedAddress,
  tee,
  tokenOf,
  visitor,
} from '#tests/support/checkout'
import type { Guest } from '#tests/support/identity'
import { useJobBoss } from '#tests/support/jobs'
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
  shops: { items: { id: string }[]; items_subtotal: Money }[]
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

    // Exactly the two facts, and nothing else of the account.
    assert.deepEqual(accountOf(view.page), { email_verified: true, has_phone: true })
    assert.deepEqual(Object.keys(accountOf(view.page) as object).sort(), [
      'email_verified',
      'has_phone',
    ])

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
    assert.deepEqual(accountOf(withoutNumber.page), { email_verified: true, has_phone: false })

    const pending = await userWithCart({ state: 'pending_verification' })
    const unverified = await html(pending.client, PATH)
    assert.equal(unverified.status, 200)
    assert.deepEqual(accountOf(unverified.page), { email_verified: false, has_phone: true })
    // Nothing about the account's status, email or name is in the prop.
    assert.deepEqual(Object.keys(accountOf(unverified.page) as object).sort(), [
      'email_verified',
      'has_phone',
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
