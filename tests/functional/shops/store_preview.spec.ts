import { test } from '@japa/runner'
import { testBrowser, type Browser } from '#tests/support/browser'
import { insertBrand } from '#tests/support/catalog'
import { signIn } from '#tests/support/courier_http'
import { useJobBoss } from '#tests/support/jobs'
import { activeShop, listed } from '#tests/support/listings'
import { addMember, createOwnerShop, setShopStatus, setStorefront } from '#tests/support/shops'
import db from '@adonisjs/lucid/services/db'

/*
 * T-SHOP-029: the preview of a store, `/seller/{shopSlug}/preview` and its catalogue under it (01 AC-FR-SHOP-016-8; docs/08
 * §2.5, docs/07 §4.5 "Page routes"; store part S4b): every member of the shop sees the store as
 * customers will, with its own products, search, filters, categories and brands, while it is a
 * draft and after; the public address of a draft stays the 404 page, its members included; nobody
 * else gets more than the 404 page of an unknown shop; and no answer, its redirect included, is
 * ever kept.
 */
type Page = {
  base: { path: string; heading: string }
  store: { name: string; slug: string }
  listing: { cards: { title: string }[]; meta: { total: number } }
  query: { q: string | null; category: string | null }
  brands: { slug: string }[]
  categories: { slug: string }[]
  published: boolean
}

const previewPath = (slug: string) => `/seller/${slug}/preview`
const cataloguePath = (slug: string) => `/seller/${slug}/preview/products`
const titles = (page: Page) => page.listing.cards.map((card) => card.title).sort()

async function open(browser: Browser, path: string) {
  const answer = await browser.request(path, {
    headers: { Accept: 'text/html' },
    redirect: 'manual',
  })
  await answer.arrayBuffer()
  return answer
}

const statusFor = async (browser: Browser, path: string) => {
  const answer = await open(browser, path)
  return answer.status
}

async function propsOf(browser: Browser, path: string) {
  await browser.open('/')
  return (await browser.props(path)) as unknown as Page
}

async function ownerOf(shopId: string) {
  const row = await db.from('shops').where('id', shopId).select('owner_user_id').firstOrFail()
  return row.owner_user_id as string
}

async function brand() {
  const id = await insertBrand()
  const row = await db.from('brands').where('id', id).select('name', 'slug').firstOrFail()
  return { id, name: row.name as string, slug: row.slug as string }
}

test.group('T-SHOP-029 the preview of a store', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })

  test('T-SHOP-029 a member sees the draft with its own products, search and filters [AC-FR-SHOP-016-8]', async ({
    assert,
  }) => {
    const [shop, other] = [await activeShop(), await activeShop()]
    const [mine, theirs] = [await brand(), await brand()]
    await listed(shop, { title: 'Draft tee', brand: mine })
    await listed(shop, { title: 'Draft jeans', category: 'jeans' })
    await listed(other, { title: 'Other watch', category: 'analog-watches', brand: theirs })
    for (const { id } of [shop, other]) {
      await setStorefront(id, { published: false, listed: false })
    }

    const owner = await signIn(await ownerOf(shop.id))
    const page = await propsOf(owner, cataloguePath(shop.slug))
    assert.deepEqual(page.base, { path: cataloguePath(shop.slug), heading: shop.name })
    assert.deepEqual([page.store.name, page.published], [shop.name, false])
    assert.deepEqual(titles(page), ['Draft jeans', 'Draft tee'])
    assert.deepEqual(
      page.brands.map((row) => row.slug),
      [mine.slug]
    )
    assert.deepEqual(
      page.categories.map((root) => root.slug),
      ['clothing']
    )

    const searched = await propsOf(owner, `${cataloguePath(shop.slug)}?q=jeans`)
    assert.deepEqual([titles(searched), searched.query.q], [['Draft jeans'], 'jeans'])
    const branded = await propsOf(owner, `${cataloguePath(shop.slug)}?brand=${mine.slug}`)
    assert.deepEqual(titles(branded), ['Draft tee'])
    const elsewhere = await propsOf(owner, `${cataloguePath(shop.slug)}?brand=${theirs.slug}`)
    assert.deepEqual(titles(elsewhere), [], 'never another store’s')

    // The public address stays closed to everyone, the owner included.
    for (const browser of [owner, testBrowser()]) {
      assert.equal(await statusFor(browser, `/shops/${shop.slug}`), 404)
      assert.equal(await statusFor(browser, `/shops/${shop.slug}/products`), 404)
    }
    await setStorefront(shop.id, { published: true, listed: false })
    const after = await propsOf(owner, cataloguePath(shop.slug))
    assert.isTrue(after.published)
    // What a customer is given at the link, and nothing of the shop beside it (07 §4.5).
    const live = await propsOf(testBrowser(), `/shops/${shop.slug}/products`)
    assert.deepEqual(after.store, live.store)
    assert.deepEqual(after.listing, live.listing)
    assert.sameMembers(Object.keys(after), [...Object.keys(live), 'published'])
  })

  test('T-SHOP-029 it is never kept: neither the page nor the redirect to its filters in order', async ({
    assert,
  }) => {
    const shop = await activeShop()
    const owner = await signIn(await ownerOf(shop.id))
    const page = await open(owner, cataloguePath(shop.slug))
    assert.deepEqual([page.status, page.headers.get('cache-control')], [200, 'private, no-store'])
    const dropped = await open(owner, `${cataloguePath(shop.slug)}?shop=else&q=tee&per_page=x`)
    assert.deepEqual(
      [dropped.status, dropped.headers.get('cache-control'), dropped.headers.get('location')],
      [302, 'private, no-store', `${cataloguePath(shop.slug)}?q=tee`]
    )
  })

  test('T-SHOP-029 every role opens it: {role}')
    .with([
      { role: 'manager' },
      { role: 'catalog_editor' },
      { role: 'order_fulfiller' },
      { role: 'viewer' },
    ])
    .run(async ({ assert }, { role }) => {
      const shop = await createOwnerShop()
      await setStorefront(shop.shopId, { published: false, listed: false })
      const member = await signIn(await addMember(shop.shopId, role))
      assert.equal(await statusFor(member, previewPath(shop.slug)), 200)
    })

  test('T-SHOP-029 it follows the shop.member gate: {status} for the {actor}')
    .with([
      { status: 'closed' as const, actor: 'owner', expected: 403 },
      { status: 'pending_review' as const, actor: 'owner', expected: 200 },
      { status: 'pending_review' as const, actor: 'manager', expected: 403 },
      { status: 'suspended' as const, actor: 'owner', expected: 200 },
    ])
    .run(async ({ assert }, { status, actor, expected }) => {
      const shop = await createOwnerShop()
      const userId = actor === 'owner' ? shop.ownerId : await addMember(shop.shopId, actor)
      await setShopStatus(shop.shopId, status)
      assert.equal(await statusFor(await signIn(userId), previewPath(shop.slug)), expected)
    })

  test('T-SHOP-029 a guest signs in first, and another shop’s owner gets the page of an unknown shop [T-SEC-001]', async ({
    assert,
  }) => {
    const [mine, theirs] = [await createOwnerShop(), await createOwnerShop()]
    const guest = await open(testBrowser(), previewPath(theirs.slug))
    assert.equal(guest.status, 302)
    const target = new URL(guest.headers.get('location') ?? '', 'http://localhost')
    assert.deepEqual(
      [target.pathname, target.searchParams.get('return_to')],
      ['/login', previewPath(theirs.slug)]
    )
    const outsider = await signIn(mine.ownerId)
    const statuses = [
      await statusFor(outsider, previewPath(theirs.slug)),
      await statusFor(outsider, previewPath('no-such-shop-anywhere')),
    ]
    assert.deepEqual(statuses, [404, 404])
  })
})
