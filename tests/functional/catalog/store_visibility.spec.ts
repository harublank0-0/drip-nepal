import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { sitemapEntries } from '#modules/catalog/sitemap'
import { chatProductCards, chatProductOfShop } from '#modules/catalog/queries'
import { clientNetwork } from '#modules/platform/rate_limits'
import { testBrowser } from '#tests/support/browser'
import { insertBrand } from '#tests/support/catalog'
import {
  addLine,
  call,
  cartOfToken,
  forgetMade,
  guestPlaceBody,
  ITEMS,
  PLACE,
  PLACED_TOTAL,
  tee,
  tokenOf,
  visitor,
} from '#tests/support/checkout'
import { key } from '#tests/support/courier_http'
import { forgetKeys, getJson, randomIPv4, type Guest } from '#tests/support/identity'
import { useJobBoss } from '#tests/support/jobs'
import { activeShop, listed, valueId } from '#tests/support/listings'
import { setStorefront } from '#tests/support/shops'

/*
 * Which stores each customer-facing read shows (01 FR-SHOP-016; docs/04a §6.1,
 * `STORES_SHOWN`; docs/06 §13.2).
 *
 * - T-CAT-019: a store outside the marketplace is on none of its surfaces (the home
 *   page, the audience, category and search pages, a typo's search, the brand filter,
 *   `listProducts` and the sitemap), while its own listing (`listProducts` with
 *   `shop`), its products and their page answer; the switch acts on the next request
 *   both ways, with no refresh in between; a draft store shows nothing anywhere.
 * - T-CART-002, T-CHK-003 (the draft case): a line of a store that went back to a draft
 *   is `unavailable`, cannot be added and cannot be ordered; turning the marketplace
 *   switch off changes neither, and the order already placed keeps its rows.
 */
const LISTING = '/api/v1/catalog/products'
const networks: string[] = []

function newVisitor(): Guest {
  const ip = randomIPv4()
  networks.push(clientNetwork(ip))
  return { browser: testBrowser(), ip }
}
const get = (path: string) => getJson(newVisitor(), path)

type Card = { title: string }
async function pageProps(path: string) {
  const browser = testBrowser()
  await browser.open('/')
  return (await browser.props(path)) as Record<string, unknown>
}

const titlesOf = (cards: Card[]) => cards.map((card) => card.title)

// The titles of a listing page's cards, and of `listProducts`.
async function onPage(path: string) {
  const { listing } = await pageProps(path)
  return titlesOf((listing as { cards: Card[] }).cards)
}
async function fromApi(query: string) {
  const { body } = await get(`${LISTING}${query}`)
  return titlesOf(body.data)
}

// Where the marketplace shows `title`, by surface; every one of them, or none.
async function surfaces(title: string, brandSlug: string, href: string) {
  const home = await pageProps('/')
  const category = await pageProps('/c/t-shirts')
  const audience = await onPage('/men')
  const search = await onPage('/search?q=visibility')
  const typo = await onPage('/search?q=visibilty')
  const products = await fromApi('')
  const branded = await fromApi(`?brand=${brandSlug}`)
  const sitemap = await sitemapEntries()
  return {
    'home': titlesOf(home.new_arrivals as Card[]).includes(title),
    'audience page': audience.includes(title),
    'category page': titlesOf((category.listing as { cards: Card[] }).cards).includes(title),
    'search page': search.includes(title),
    'typo search': typo.includes(title),
    'brand filter': (category.brands as { slug: string }[]).some((item) => item.slug === brandSlug),
    'listProducts': products.includes(title),
    'listProducts by brand': branded.includes(title),
    'sitemap': sitemap.some((entry) => entry.loc === href),
  }
}
const everywhere = (value: boolean) => ({
  'home': value,
  'audience page': value,
  'category page': value,
  'search page': value,
  'typo search': value,
  'brand filter': value,
  'listProducts': value,
  'listProducts by brand': value,
  'sitemap': value,
})

test.group('T-CAT-019 the marketplace and a store of its own', (group) => {
  group.each.teardown(async () => {
    for (const network of networks.splice(0)) await forgetKeys('catalog_ip', network)
  })

  test('T-CAT-019 the switch acts on every marketplace surface at once, and never on the store itself [AC-FR-SHOP-016-3, AC-FR-SHOP-016-4]', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const brandId = await insertBrand()
    const brand = await db.from('brands').where('id', brandId).select('name', 'slug').firstOrFail()
    const title = 'Visibility tee'
    const product = await listed(shop, {
      title,
      audience: [await valueId('audience', 'men')],
      brand: { id: brandId, name: brand.name, slug: brand.slug },
    })
    const href = `/p/${product.slug}-${product.publicId.toLowerCase()}`
    const own = () => fromApi(`?shop=${shop.slug}`)
    const productRow = () => db.from('products').where('id', product.productId).firstOrFail()
    const listingRow = () =>
      db.from('product_listings').where('product_id', product.productId).firstOrFail()
    const before = { product: await productRow(), listing: await listingRow() }

    for (const on of [true, false, true, false]) {
      await setStorefront(shop.id, { published: true, listed: on })
      assert.deepEqual(await surfaces(title, brand.slug, href), everywhere(on), `listed: ${on}`)
      // The store itself, by its link, whatever the switch says.
      assert.deepEqual(await own(), [title])
      const read = await get(`${LISTING}/${product.publicId}`)
      assert.equal(read.status, 200)
      // Its product has the marketplace's page while listed, and the store's own page always.
      const page = await testBrowser().request(href)
      assert.equal(page.status, on ? 200 : 302)
      if (!on) assert.equal(page.headers.get('location'), `/shops/${shop.slug}${href}`)
      const inStore = await testBrowser().request(`/shops/${shop.slug}${href}`)
      assert.equal(inStore.status, 200)
      assert.equal(inStore.headers.get('x-robots-tag'), on ? null : 'noindex')
      assert.isNotNull(await chatProductOfShop(shop.id, product.publicId))
      const cards = await chatProductCards([product.productId])
      assert.isNotNull(cards.get(product.productId)?.listing)
    }
    // Discovery is read, never copied: the product and its listing row did not change.
    assert.deepEqual({ product: await productRow(), listing: await listingRow() }, before)
  })

  test('T-CAT-019 the search page does not open a store by its name when it is not listed', async ({
    assert,
  }) => {
    const shop = await activeShop()
    await listed(shop, { title: 'Hidden visibility tee' })
    await setStorefront(shop.id, { published: true, listed: false })
    assert.deepEqual(await onPage(`/search?q=visibility&shop=${shop.slug}`), [])
  })

  test('T-CAT-019 a draft store shows nothing, whatever the switch says [AC-FR-SHOP-016-1]', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const brandId = await insertBrand()
    const brand = await db.from('brands').where('id', brandId).select('name', 'slug').firstOrFail()
    const title = 'Visibility tee'
    const product = await listed(shop, {
      title,
      audience: [await valueId('audience', 'men')],
      brand: { id: brandId, name: brand.name, slug: brand.slug },
    })
    const href = `/p/${product.slug}-${product.publicId.toLowerCase()}`
    await setStorefront(shop.id, { published: false, listed: true })
    assert.deepEqual(await surfaces(title, brand.slug, href), everywhere(false))
    assert.deepEqual(await fromApi(`?shop=${shop.slug}`), [])
    const read = await get(`${LISTING}/${product.publicId}`)
    assert.equal(read.status, 404)
    const page = await testBrowser().request(href)
    assert.equal(page.status, 404)
    assert.isNull(await chatProductOfShop(shop.id, product.publicId))
    const cards = await chatProductCards([product.productId])
    assert.deepEqual(cards.get(product.productId), { title, listing: null })
  })
})

test.group('T-CART-002 T-CHK-003 the cart of a store that goes back to a draft', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.teardown(forgetMade)

  test('T-CART-002 T-CHK-003 its line cannot be bought; outside the marketplace it still can [AC-FR-SHOP-016-4]', async ({
    assert,
  }) => {
    const t = await tee()
    const { shopId } = t.w.shop
    const client = await visitor()
    // What the cart holds stays when the store leaves the marketplace; nothing new goes in (T-SHOP-027).
    await addLine(client, t.bm, 2)
    await addLine(client, t.wm, 1)
    await setStorefront(shopId, { published: true, listed: false })
    const { token } = tokenOf(client)
    const open = await call(client, 'GET', '/api/v1/cart')
    assert.deepEqual(open.body.data.notices, [])

    await setStorefront(shopId, { published: false, listed: true })
    const closed = await call(client, 'GET', '/api/v1/cart')
    assert.deepEqual(
      closed.body.data.notices.map((notice: { kind: string }) => notice.kind),
      ['unavailable', 'unavailable']
    )
    assert.equal(closed.body.data.items_subtotal.amount_minor, 0)
    const added = await call(client, 'POST', ITEMS, { variant_id: t.wm, quantity: 1 })
    assert.equal(added.status, 404, added.text)
    const place = async () => {
      const cart = await cartOfToken(token)
      return call(client, 'POST', PLACE, guestPlaceBody(PLACED_TOTAL, cart.version), {
        'Idempotency-Key': key(),
      })
    }
    const refused = await place()
    assert.equal(refused.status, 409, refused.text)
    assert.equal(refused.body.code, 'CART_CHANGED')
    assert.deepEqual(
      [...new Set(refused.body.errors.map((item: { code: string }) => item.code))],
      ['shop_unavailable']
    )
    assert.lengthOf(await db.from('shop_orders').where('shop_id', shopId), 0)

    await setStorefront(shopId, { published: true, listed: false })
    const placed = await place()
    assert.equal(placed.status, 201, placed.text)
    const order = () => db.from('shop_orders').where('shop_id', shopId).firstOrFail()
    const before = await order()
    await setStorefront(shopId, { published: false, listed: false })
    assert.deepEqual(await order(), before)
  })
})
