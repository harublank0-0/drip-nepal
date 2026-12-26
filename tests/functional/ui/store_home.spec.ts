import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { appUrl } from '#config/storefront'
import { sitemapEntries } from '#modules/catalog/sitemap'
import { testBrowser, type Browser } from '#tests/support/browser'
import { signIn } from '#tests/support/courier_http'
import { useJobBoss } from '#tests/support/jobs'
import { activeShop, listed } from '#tests/support/listings'
import { setStorefront } from '#tests/support/shops'

/*
 * A store's home `/shops/{shopSlug}` and its preview (01 FR-SRCH-003, FR-SHOP-016; docs/08 §2.2,
 * §3.1; ADR-0017 decisions 6 and 8).
 *
 * - T-SHOP-030: the home shows the store's newest products, at most eight and its own only, and
 *   the categories they are in; a section with nothing to show is left out; an address with a
 *   listing parameter is a 301 to the catalogue with the same query, and any other parameter is
 *   left alone; the canonical link names the home, and a store outside the marketplace is
 *   `noindex` and in no sitemap; a listed one's sitemap names its home and its catalogue; the
 *   preview is the same page, its links under the preview, never stored.
 */
type Page = {
  base: { path: string; products_path: string }
  store: { name: string }
  new_arrivals: { title: string }[]
  categories: { slug: string; children: { slug: string }[] }[]
  seo: { canonical: string; noindex: boolean }
}

async function propsOf(browser: Browser, path: string) {
  await browser.open('/')
  return (await browser.props(path)) as unknown as Page
}
const props = (path: string) => propsOf(testBrowser(), path)
const request = (path: string) => testBrowser().request(path, { redirect: 'manual' })
const markupOf = (html: string) =>
  html.replaceAll(/<script[\s\S]*?<\/script>/g, '').replaceAll(/data-page="[^"]*"/g, '')
const markup = async (path: string) => {
  const response = await request(path)
  return markupOf(await response.text())
}

test.group('T-SHOP-030 the home of a store', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })

  test('T-SHOP-030 its newest eight products and no other store’s, its categories, and the way to the catalogue [AC-FR-SRCH-003-1]', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const other = await activeShop()
    const earlier = '2026-10-01T00:00:00Z'
    await listed(shop, { title: 'Oldest jeans', category: 'jeans', publishedAt: earlier })
    for (let n = 1; n <= 8; n++) await listed(shop, { title: `Tee ${n}` })
    await listed(other, { title: 'Other watch', category: 'analog-watches' })

    const page = await props(`/shops/${shop.slug}`)
    const root = `/shops/${shop.slug}`
    assert.deepEqual(page.base, { path: root, products_path: `${root}/products` })
    assert.equal(page.store.name, shop.name)
    const titles = page.new_arrivals.map((card) => card.title)
    assert.lengthOf(titles, 8)
    assert.notInclude(titles, 'Oldest jeans')
    assert.notInclude(titles, 'Other watch')
    assert.deepEqual(
      page.categories.map((node) => node.slug),
      ['clothing']
    )

    const html = await markup(root)
    assert.include(html, `href="${root}/products"`)
    assert.include(html, 'New arrivals')
    assert.include(html, 'Shop by category')
    // The tiles lead into the catalogue, one per category under the single root.
    for (const child of page.categories[0].children) {
      assert.include(html, `href="${root}/products?category=${child.slug}"`)
    }
    assert.include(html, 'Delivery, payment and returns')
  })

  test('T-SHOP-030 a section with nothing to show is left out', async ({ assert }) => {
    const shop = await activeShop()
    const root = `/shops/${shop.slug}`
    const bare = await markup(root)
    for (const absent of ['New arrivals', 'Shop by category', 'Shop all products']) {
      assert.notInclude(bare, absent)
    }
    assert.include(bare, 'Delivery, payment and returns')

    await listed(shop, { title: 'Only tee' })
    const one = await markup(root)
    assert.include(one, 'Only tee')
    assert.include(one, 'Shop all products')
    assert.notInclude(one, 'Shop by category')
  })

  test('T-SHOP-030 a listing parameter is a 301 to the catalogue with the same query [ADR-0017 decision 6]', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const old = `${shop.slug.slice(0, 30)}-old`
    await db
      .table('slug_redirects')
      .insert({ entity_type: 'shop', old_slug: old, entity_id: shop.id })
    const root = `/shops/${shop.slug}`
    for (const query of [
      'q=tee',
      'category=t-shirts&sort=price_asc',
      'page=2',
      'audience=men',
      'in_stock=true&utm_source=x',
    ]) {
      for (const slug of [shop.slug, old, shop.slug.toUpperCase()]) {
        const response = await request(`/shops/${slug}?${query}`)
        assert.equal(response.status, 301, `${slug}?${query}`)
        assert.equal(response.headers.get('location'), `${root}/products?${query}`)
        assert.equal(response.headers.get('cache-control'), 'private, max-age=86400')
      }
    }
    // What apps add to a shared link stays on the home.
    const shared = await request(`${root}?fbclid=abc&utm_source=x`)
    assert.equal(shared.status, 200)
    for (const asked of [old, shop.slug.toUpperCase()]) {
      const response = await request(`/shops/${asked}`)
      assert.deepEqual([response.status, response.headers.get('location')], [301, root])
    }
  })

  test('T-SHOP-030 the canonical link, noindex and the sitemap, for both pages [AC-FR-SHOP-016-4]', async ({
    assert,
  }) => {
    const shop = await activeShop()
    await listed(shop, { title: 'Quiet tee' })
    const root = `/shops/${shop.slug}`
    for (const on of [true, false]) {
      await setStorefront(shop.id, { published: true, listed: on })
      const page = await props(root)
      assert.deepEqual(page.seo, { canonical: `${appUrl}${root}`, noindex: !on })
      const entries = await sitemapEntries()
      const locations = new Set(entries.map((entry) => entry.loc))
      assert.deepEqual([locations.has(root), locations.has(`${root}/products`)], [on, on])
    }
  })

  test('T-SHOP-030 the preview of the home: the same page, under the preview, never stored [AC-FR-SHOP-016-8]', async ({
    assert,
  }) => {
    const shop = await activeShop()
    await listed(shop, { title: 'Draft tee' })
    await setStorefront(shop.id, { published: false, listed: false })
    const row = await db.from('shops').where('id', shop.id).select('owner_user_id').firstOrFail()
    const owner = await signIn(row.owner_user_id as string)
    const root = `/seller/${shop.slug}/preview`

    const draft = await propsOf(owner, root)
    assert.deepEqual(draft.base, { path: root, products_path: `${root}/products` })
    assert.deepEqual(
      draft.new_arrivals.map((card) => card.title),
      ['Draft tee']
    )
    const page = await owner.request(root, { headers: { Accept: 'text/html' } })
    assert.equal(page.headers.get('cache-control'), 'private, no-store')
    await page.arrayBuffer()

    const searched = await owner.request(`${root}?q=tee`, { redirect: 'manual' })
    assert.deepEqual(
      [searched.status, searched.headers.get('location'), searched.headers.get('cache-control')],
      [302, `${root}/products?q=tee`, 'private, no-store']
    )
    await searched.arrayBuffer()

    await setStorefront(shop.id, { published: true, listed: true })
    const after = await propsOf(owner, root)
    const live = await props(`/shops/${shop.slug}`)
    assert.deepEqual(after.store, live.store)
    assert.deepEqual(after.new_arrivals, live.new_arrivals)
    assert.deepEqual(after.categories, live.categories)
    assert.sameMembers(Object.keys(after), [...Object.keys(live), 'store_url', 'published'])
  })
})
