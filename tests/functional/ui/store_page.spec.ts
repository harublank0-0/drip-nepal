import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { appUrl } from '#config/storefront'
import { sitemapEntries } from '#modules/catalog/sitemap'
import { testBrowser } from '#tests/support/browser'
import { insertBrand } from '#tests/support/catalog'
import { signIn, statusOf } from '#tests/support/courier_http'
import { useJobBoss } from '#tests/support/jobs'
import { activeShop, listed, valueId } from '#tests/support/listings'
import { insertLocation, insertPickupAddress } from '#tests/support/schema_rows'
import { createOwnerShop, setShopStatus, setStorefront } from '#tests/support/shops'
import { configureShipping, readyAsset } from '#tests/support/storefront_products'

/*
 * A store's catalogue `/shops/{shopSlug}/products` (01 FR-SRCH-003, FR-SHOP-016; docs/08 §2.2,
 * §3.1; ADR-0017 decisions 6 and 8; store part S3). Its home is in `store_home.spec.ts`.
 *
 * - T-SHOP-026: the page shows the store as `getPublicShop` answers it and its own products
 *   only, with the search, the filters and the categories and brands it has; it answers for a
 *   store outside the marketplace, then `noindex` and out of the sitemap; an unknown slug, a
 *   draft and every other status are one 404 page; a retired slug, and another case of the
 *   current one, are a 301 that keeps the query; `shop` and `nav` are dropped; the canonical
 *   link names the page without a search, a category or a filter; the product page links it.
 */
type Page = {
  base: { path: string; heading: string }
  store: Record<string, unknown> & { name: string }
  listing: { cards: { title: string; href: string }[]; meta: { total: number; pages: number } }
  query: { category: string | null; q: string | null }
  brands: { slug: string }[]
  categories: { slug: string; children: { slug: string; children: { slug: string }[] }[] }[]
  suggestions: unknown[]
  seo: { canonical: string; noindex: boolean }
}

async function props(path: string) {
  const browser = testBrowser()
  await browser.open('/')
  return (await browser.props(path)) as unknown as Page
}
const request = (path: string) => testBrowser().request(path, { redirect: 'manual' })
async function inSitemap(path: string) {
  const entries = await sitemapEntries()
  return entries.some((entry) => entry.loc === path)
}
// The rendered markup, without the page's props, which name everything too.
const markupOf = (html: string) =>
  html.replaceAll(/<script[\s\S]*?<\/script>/g, '').replaceAll(/data-page="[^"]*"/g, '')
const titles = (page: Page) => page.listing.cards.map((card) => card.title).sort()

test.group('T-SHOP-026 the catalogue of a store', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })

  test('T-SHOP-026 the store, its products only, and the categories and brands it has [AC-FR-SRCH-003-1]', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const other = await activeShop()
    const brandOf = async () => {
      const id = await insertBrand()
      const row = await db.from('brands').where('id', id).select('name', 'slug').firstOrFail()
      return { id, name: row.name as string, slug: row.slug as string }
    }
    const [mine, theirs] = [await brandOf(), await brandOf()]
    const men = await valueId('audience', 'men')
    const tee = await listed(shop, { title: 'Store tee', brand: mine, audience: [men] })
    await listed(shop, { title: 'Store jeans', category: 'jeans' })
    await listed(other, { title: 'Other watch', category: 'analog-watches', brand: theirs })

    const page = await props(`/shops/${shop.slug}/products`)
    assert.deepEqual(page.base, { path: `/shops/${shop.slug}/products`, heading: shop.name })
    assert.equal(page.store.name, shop.name)
    assert.deepEqual(titles(page), ['Store jeans', 'Store tee'])
    assert.include(
      page.listing.cards.map((card) => card.href),
      `/p/${tee.slug}-${tee.publicId.toLowerCase()}`
    )
    assert.deepEqual(
      page.brands.map((brand) => brand.slug),
      [mine.slug]
    )
    // Only the categories that lead to one of its products.
    assert.deepEqual(
      page.categories.map((root) => root.slug),
      ['clothing']
    )
    assert.sameMembers(
      page.categories[0].children.flatMap((child) => child.children.map((leaf) => leaf.slug)),
      ['t-shirts', 'jeans']
    )

    // The search names the store; the cards leave out the name the title already says.
    const response = await request(`/shops/${shop.slug}/products`)
    const markup = markupOf(await response.text())
    assert.include(markup, `placeholder="Search ${shop.name}"`)
    assert.include(markup, mine.name)
    assert.notInclude(markup, `>${shop.name}</p>`)
    // One region named "Products", whose cards are headings under the page's own.
    assert.lengthOf([...markup.matchAll(/<section[^>]*aria-label="Products"/g)], 1)
    assert.notMatch(markup, /<section[^>]*aria-labelledby="store-products"/)
    assert.match(markup, /<h3[^>]*>Store tee<\/h3>/)

    // The row of categories keeps the search and the filters, and says which one is shown.
    const [first] = page.categories[0].children
    const filtered = await request(
      `/shops/${shop.slug}/products?q=store&category=${first.slug}&in_stock=true`
    )
    const narrowed = markupOf(await filtered.text())
    for (const child of page.categories[0].children) {
      assert.include(
        narrowed,
        `href="/shops/${shop.slug}/products?q=store&amp;category=${child.slug}&amp;in_stock=true"`
      )
    }
    assert.lengthOf([...narrowed.matchAll(/aria-current="true"/g)], 1)

    // Its search, its filters and its categories, on the page's own address.
    assert.deepEqual(titles(await props(`/shops/${shop.slug}/products?q=jeans`)), ['Store jeans'])
    assert.deepEqual(titles(await props(`/shops/${shop.slug}/products?category=t-shirts`)), [
      'Store tee',
    ])
    assert.deepEqual(titles(await props(`/shops/${shop.slug}/products?audience=men`)), [
      'Store tee',
    ])
    const none = await props(`/shops/${shop.slug}/products?q=watch`)
    assert.deepEqual(titles(none), [])
    assert.deepEqual(none.suggestions, [], 'nothing of the marketplace is suggested')
  })

  test('T-SHOP-026 what the store publishes about itself, and never its owner [AC-FR-SHOP-003-3, RF-36]', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    await configureShipping({ shop, owner: await signIn(shop.ownerId) })
    await insertLocation()
    const addressId = await insertPickupAddress(shop.shopId)
    await db.from('shop_addresses').where('id', addressId).update({ is_default: true })
    const logo = await readyAsset(shop.shopId, shop.ownerId, 320)
    await db.from('media_assets').where('id', logo).update({ kind: 'shop_logo' })
    await db
      .from('shops')
      .where('id', shop.shopId)
      .update({ logo_media_id: logo, description: 'Streetwear, <b>made</b> in Asan.' })
    await setStorefront(shop.shopId, { published: true, listed: false })

    const { store } = await props(`/shops/${shop.slug}`)
    assert.sameMembers(Object.keys(store), [
      'slug',
      'name',
      'description',
      'logo',
      'banner',
      'district',
      'return_policy',
      'contact',
      'social',
      'delivery',
    ])
    // .env.test has no public media address, so an image is there with no URL (T-UI-046).
    assert.properties(store.logo as object, ['src', 'srcset'])
    assert.isNull(store.banner)
    assert.deepEqual(store.district, { code: '306', name: 'Kathmandu' })
    assert.isNotEmpty(store.delivery)

    const response = await request(`/shops/${shop.slug}`)
    assert.equal(response.status, 200)
    const html = await response.text()
    const owner = await db.from('users').where('id', shop.ownerId).firstOrFail()
    for (const secret of [shop.ownerId, owner.email, 'Ram Thapa', 'originals/']) {
      assert.notInclude(html, secret)
    }
    // The server HTML has the store before any script runs, and the text is text.
    assert.match(html, /<h1[^>]*>[^<]+<\/h1>/)
    assert.include(html, 'Streetwear, &lt;b&gt;made&lt;/b&gt; in Asan.')
  })

  test('T-SHOP-026 a store outside the marketplace has its page, noindex and out of the sitemap [AC-FR-SHOP-016-4]', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const brandId = await insertBrand()
    const brand = await db.from('brands').where('id', brandId).select('name', 'slug').firstOrFail()
    await listed(shop, {
      title: 'Quiet tee',
      brand: { id: brandId, name: brand.name, slug: brand.slug },
    })
    const path = `/shops/${shop.slug}/products`
    for (const on of [true, false, true]) {
      await setStorefront(shop.id, { published: true, listed: on })
      const page = await props(path)
      assert.deepEqual(titles(page), ['Quiet tee'])
      // The filters of the store are its own whatever the switch says.
      assert.deepEqual(
        page.brands.map((item) => item.slug),
        [brand.slug]
      )
      assert.deepEqual(
        page.categories.map((root) => root.slug),
        ['clothing']
      )
      assert.equal(page.seo.noindex, !on)
      assert.equal(page.seo.canonical, `${appUrl}${path}`)
      assert.equal(await inSitemap(path), on)
    }
  })

  test('T-SHOP-026 an unknown slug, a draft and a shop that is not active are the same 404 page [AC-FR-SRCH-003-2, AC-FR-SHOP-016-1]', async ({
    assert,
  }) => {
    const shop = await activeShop()
    await listed(shop, { title: 'Hidden tee' })
    const path = `/shops/${shop.slug}/products`
    // The page without what changes on every request, or names the address asked for.
    const read = async (address: string) => {
      const response = await request(address)
      const html = await response.text()
      assert.notInclude(html, shop.name)
      assert.notInclude(html, 'Hidden tee')
      return {
        status: response.status,
        cache: response.headers.get('cache-control'),
        robots: response.headers.get('x-robots-tag'),
        markup: markupOf(html),
      }
    }
    const unknown = await read('/shops/no-such-store')
    assert.equal(unknown.status, 404)
    await setStorefront(shop.id, { published: false, listed: true })
    assert.deepEqual(await read(path), unknown)
    assert.isFalse(await inSitemap(path))
    await setStorefront(shop.id, { published: true, listed: true })
    for (const status of ['pending_review', 'rejected', 'suspended', 'closed'] as const) {
      const closed = await createOwnerShop()
      await setShopStatus(closed.shopId, status)
      assert.deepEqual(await read(`/shops/${closed.slug}/products`), unknown, status)
      assert.deepEqual(await read(`/shops/${closed.slug}`), unknown, status)
    }
    for (const odd of [
      '/shops/a',
      '/shops/%00',
      '/shops/not a slug',
      '/shops',
      '/shops/a/products',
      '/shops/no-such-store/products',
    ]) {
      const { status } = await read(odd)
      assert.equal(status, 404, odd)
    }
  })

  test('T-SHOP-026 a retired slug and another case answer 301 to the current address, with the query [AC-FR-SRCH-003-2]', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const old = `${shop.slug.slice(0, 30)}-old`
    await db
      .table('slug_redirects')
      .insert({ entity_type: 'shop', old_slug: old, entity_id: shop.id })
    const current = `/shops/${shop.slug}/products`
    for (const [asked, target] of [
      [`/shops/${old}/products`, current],
      [`/shops/${old}/products?q=tee&page=2`, `${current}?q=tee&page=2`],
      [`/shops/${shop.slug.toUpperCase()}/products`, current],
      // The query is the page's own: what it does not take is dropped in the same step.
      [`${current}?shop=other&nav=men&q=tee`, `${current}?q=tee`],
    ]) {
      const response = await request(asked)
      assert.equal(response.status, 301, asked)
      assert.equal(
        new URL(response.headers.get('location')!, appUrl).search,
        new URL(target, appUrl).search
      )
      assert.equal(new URL(response.headers.get('location')!, appUrl).pathname, current)
      assert.equal(response.headers.get('cache-control'), 'private, max-age=86400')
    }
    // A draft's retired slug says nothing.
    await setStorefront(shop.id, { published: false, listed: false })
    assert.equal(await statusOf(request(`/shops/${old}/products`)), 404)
  })

  test('T-SHOP-026 the canonical link names the plain page, and a search is noindex [T-CAT-006]', async ({
    assert,
  }) => {
    const shop = await activeShop()
    for (const title of ['One tee', 'Two tee', 'Three tee']) await listed(shop, { title })
    const plain = `${appUrl}/shops/${shop.slug}/products`
    const seo = async (query: string) => {
      const page = await props(`/shops/${shop.slug}/products${query}`)
      return page.seo
    }
    assert.deepEqual(await seo(''), { canonical: plain, noindex: false })
    assert.deepEqual(await seo('?category=t-shirts'), { canonical: plain, noindex: false })
    assert.deepEqual(await seo('?sort=price_asc'), { canonical: plain, noindex: false })
    assert.deepEqual(await seo('?q=tee'), { canonical: plain, noindex: true })
    assert.deepEqual(await seo('?page=9'), { canonical: `${plain}?page=9`, noindex: true })
  })

  test('T-SHOP-026 the product page links the store', async ({ assert }) => {
    const shop = await activeShop()
    const product = await listed(shop, { title: 'Linked tee' })
    const response = await request(`/p/${product.slug}-${product.publicId.toLowerCase()}`)
    assert.equal(response.status, 200)
    assert.include(await response.text(), `href="/shops/${shop.slug}"`)
  })
})
