import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { appUrl } from '#config/storefront'
import { recentPlacedOrder } from '#modules/orders/queries'
import {
  ITEMS,
  PLACE,
  call,
  cartOfToken,
  customer,
  forgetMade,
  guestPlaceBody,
  tee,
  tokenOf,
  visitor,
} from '#tests/support/checkout'
import { key, statusOf } from '#tests/support/courier_http'
import type { Guest } from '#tests/support/identity'
import { useJobBoss } from '#tests/support/jobs'
import { insertGuestOrder } from '#tests/support/schema_rows'
import { setShopStatus, setStorefront } from '#tests/support/shops'
import { activeShop, listed } from '#tests/support/listings'

/*
 * T-SHOP-027: shopping inside a store of its own (01 FR-SHOP-016, AC-FR-SHOP-016-1, -4 and -7;
 * docs/08 §2.2; ADR-0017 decisions 6 and 8; store part S3b). The marketplace's product, cart,
 * checkout, confirmation and tracking pages under `/shops/{shopSlug}`:
 *
 * - a guest buys from a store that the marketplace does not list, from its link to its tracking
 *   page, and every link of every page on the way stays in the store or is an account or legal page;
 * - an order's pages are where the order belongs, whichever address is asked for, and stay
 *   readable after the store closes;
 * - an unknown slug, a draft and a suspended store are one 404 page, and a retired slug is a 301
 *   to the same page;
 * - a product is on its own store's page only, and has one canonical address;
 * - the marketplace's cart takes nothing of a store the marketplace does not list, and keeps what
 *   it had;
 * - the pages are as private as the marketplace's: headers, encrypted history, no order of another
 *   checkout.
 */
type PageData = { component: string; props: Record<string, any>; encryptHistory?: boolean }

const WHITE = 129900
const FEE = 10000

// A page as a browser first gets it: nothing is followed.
async function open(client: Guest, path: string) {
  const response = await client.browser.request(path, {
    headers: { 'Accept': 'text/html', 'X-Forwarded-For': client.ip },
  })
  const text = await response.text()
  const json = /<script data-page="app" type="application\/json">([^<]*)<\/script>/.exec(text)?.[1]
  return {
    status: response.status,
    location: response.headers.get('location'),
    headers: response.headers,
    markup: text.replaceAll(/<script[\s\S]*?<\/script>/g, ''),
    page: JSON.parse(json ?? 'null') as PageData | null,
  }
}
const goes = async (client: Guest, path: string) => {
  const { status, location } = await open(client, path)
  return { status, location }
}

// The site's own addresses that the page links to.
const linksOf = (markup: string) => [
  ...new Set(
    [...markup.matchAll(/<a\b[^>]*\shref="(\/[^"]*)"/g)].map((match) =>
      match[1].replaceAll('&amp;', '&')
    )
  ),
]
// The pages a store does not have: the customer's one account, and the documents of DripNepal.
const SHARED_PAGE = /^\/(login|account|messages|legal|seller)(\/|\?|$)/

async function store(options: { listed: boolean }) {
  const t = await tee()
  await setStorefront(t.w.shop.shopId, { published: true, listed: options.listed })
  const row = await db
    .from('products')
    .where('id', t.made.productId)
    .select('slug', 'public_id')
    .firstOrFail()
  const { name } = await db.from('shops').where('id', t.w.shop.shopId).select('name').firstOrFail()
  const { slug, shopId } = t.w.shop
  return {
    slug,
    shopId,
    name: name as string,
    root: `/shops/${slug}`,
    white: t.wm,
    product: `/p/${row.slug}-${String(row.public_id).toLowerCase()}`,
  }
}
type Store = Awaited<ReturnType<typeof store>>

const add = (client: Guest, s: Store, shop?: string) =>
  call(client, 'POST', ITEMS, { variant_id: s.white, quantity: 1, ...(shop ? { shop } : {}) })

// A guest's order for one white M, from the store's own cart or, without `inStore`, the marketplace's.
async function placed(client: Guest, s: Store, inStore: boolean) {
  const added = await add(client, s, inStore ? s.slug : undefined)
  if (added.status !== 200) throw new Error(`addCartItem answered ${added.status}`)
  tokenOf(client)
  const response = await call(
    client,
    'POST',
    PLACE,
    {
      ...guestPlaceBody(WHITE + FEE, added.body.data.version),
      ...(inStore ? { shop: s.slug } : {}),
    },
    { 'Idempotency-Key': key() }
  )
  if (response.status !== 201) throw new Error(`placeOrder answered ${response.text}`)
  return response.body.data as { number: string; next_action: { url: string } }
}

test.group('T-SHOP-027 shopping inside a store', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.teardown(forgetMade)

  test('T-SHOP-027 a guest buys by the link of a store outside the marketplace and never leaves it [AC-FR-SHOP-016-4, AC-FR-SHOP-016-7]', async ({
    assert,
  }) => {
    const s = await store({ listed: false })
    const client = await visitor()
    const inStore = async (path: string, component: string) => {
      const view = await open(client, path)
      assert.equal(view.status, 200, path)
      assert.equal(view.page?.component, component)
      assert.deepEqual(
        view.page?.props.current_store,
        { slug: s.slug, name: s.name, logo: null },
        path
      )
      const strays = linksOf(view.markup).filter(
        (link) =>
          !(link === s.root || link.startsWith(`${s.root}/`) || link.startsWith(`${s.root}?`))
      )
      assert.deepEqual(
        strays.filter((link) => !SHARED_PAGE.test(link)),
        [],
        `${path} links out of the store`
      )
      return view
    }

    // The listing row is a job's; this one is written as the job writes it.
    const card = await listed(
      { id: s.shopId, slug: s.slug, name: s.name },
      { title: 'In the store' }
    )
    const front = await inStore(s.root, 'storefront/shop')
    assert.include(linksOf(front.markup), `${s.root}/p/${card.slug}-${card.publicId.toLowerCase()}`)
    assert.include(linksOf(front.markup), `/login?return_to=${encodeURIComponent(s.root)}`)
    assert.include(linksOf(front.markup), `${s.root}/products`)
    const catalogue = await inStore(`${s.root}/products`, 'storefront/shop_products')
    assert.include(linksOf(catalogue.markup), s.root)
    const product = await inStore(`${s.root}${s.product}`, 'storefront/product')
    assert.equal(product.page?.props.cart_count, 0)

    assert.equal(await statusOf(add(client, s, s.slug)), 200)
    const cart = await inStore(`${s.root}/cart`, 'storefront/cart')
    assert.equal(cart.page?.props.cart.item_count, 1)
    assert.equal(cart.page?.props.cart_count, 1)
    assert.include(linksOf(cart.markup), `${s.root}/checkout`)
    assert.equal(cart.page?.props.seo.canonical, `${appUrl}${s.root}/cart`)
    // The marketplace's cart is another one, and its pages are not in the store.
    const market = await open(client, '/cart')
    assert.equal(market.page?.props.cart.item_count, 0)
    assert.equal(market.page?.props.cart_count, 0)
    assert.isNull(market.page?.props.current_store)

    const checkout = await inStore(`${s.root}/checkout`, 'storefront/checkout')
    assert.equal(checkout.page?.props.cart.item_count, 1)

    const { token } = tokenOf(client)
    const { version } = await cartOfToken(token)
    const bought = await call(
      client,
      'POST',
      PLACE,
      { ...guestPlaceBody(WHITE + FEE, version), shop: s.slug },
      { 'Idempotency-Key': key() }
    )
    assert.equal(bought.status, 201, bought.text)
    const { number, next_action: next } = bought.body.data
    assert.equal(next.url, `${s.root}/checkout/complete/${number}`)
    await inStore(next.url, 'storefront/checkout_complete')
    await inStore(`${s.root}/track/${number}`, 'storefront/track_order')
    await inStore(`${s.root}/track`, 'storefront/track')
    const row = await db.from('orders').where('number', number).firstOrFail()
    assert.equal(row.purchase_channel, 'storefront')
  })

  test('T-SHOP-027 the confirmation and the tracking of an order are where it was bought, and outlive the store [AC-FR-SHOP-016-7]', async ({
    assert,
  }) => {
    const s = await store({ listed: true })
    const client = await visitor()
    const own = await placed(client, s, true)
    const market = await placed(client, s, false)
    assert.equal(market.next_action.url, `/checkout/complete/${market.number}`)

    for (const page of ['/checkout/complete', '/track']) {
      const [ownPath, marketPath] = [`${page}/${own.number}`, `${page}/${market.number}`]
      // The links of the emails and the texts name the marketplace's address.
      assert.deepEqual(await goes(client, ownPath), { status: 302, location: s.root + ownPath })
      const shown = await open(client, s.root + ownPath)
      assert.equal(shown.status, 200)
      assert.equal(shown.page?.props.current_store.slug, s.slug)
      assert.equal(shown.page?.props.seo.canonical, `${appUrl}${s.root}${ownPath}`)
      assert.notProperty(shown.page?.props.order, 'storeSlug')
      assert.deepEqual(
        linksOf(shown.markup).filter((link) =>
          /^\/(\?|$|cart|track|checkout|p\/|search)/.test(link)
        ),
        []
      )
      assert.deepEqual(await goes(client, s.root + marketPath), {
        status: 302,
        location: marketPath,
      })
      assert.equal(await statusOf(open(client, marketPath)), 200)
    }

    // The switch moves nothing; a store that closes gives its orders back to the marketplace's pages.
    await setStorefront(s.shopId, { published: true, listed: false })
    assert.equal(await statusOf(open(client, `${s.root}/track/${own.number}`)), 200)
    await setStorefront(s.shopId, { published: false, listed: true })
    for (const page of ['/checkout/complete', '/track']) {
      const path = `${page}/${own.number}`
      assert.deepEqual(await goes(client, s.root + path), { status: 302, location: path })
      assert.equal(await statusOf(open(client, path)), 200)
    }
  })

  test('T-SHOP-027 a stranger learns nothing of an order from where its page is [T-SEC-001]', async ({
    assert,
  }) => {
    const s = await store({ listed: true })
    const buyer = await visitor()
    const own = await placed(buyer, s, true)
    const stranger = await visitor()
    const { client: account } = await customer()
    const unknown = 'DN-ZZZZZZZ'
    for (const who of [stranger, account]) {
      for (const root of ['', s.root]) {
        for (const page of ['/checkout/complete', '/track']) {
          const real = await goes(who, `${root}${page}/${own.number}`)
          const made = await goes(who, `${root}${page}/${unknown}`)
          assert.equal(real.status, made.status, `${root}${page}`)
          assert.equal(
            real.location?.replace(own.number, unknown) ?? null,
            made.location,
            `${root}${page}`
          )
          assert.notEqual(real.status, 302)
        }
      }
    }
  })

  test('T-SHOP-027 an unknown slug, a draft and a suspended store are one 404 page; an order page goes to the marketplace alike [AC-FR-SHOP-016-1]', async ({
    assert,
  }) => {
    const draft = await store({ listed: true })
    await setStorefront(draft.shopId, { published: false, listed: true })
    const suspended = await store({ listed: true })
    await setShopStatus(suspended.shopId, 'suspended')
    const client = await visitor()
    // The last one names no slug at all, and the router takes it.
    const roots = ['/shops/no-such-store-here', draft.root, suspended.root, '/shops/']
    for (const page of [draft.product, '/cart', '/checkout', '/track']) {
      const answers = await Promise.all(roots.map((root) => open(client, `${root}${page}`)))
      for (const answer of answers) {
        assert.equal(answer.status, 404, page)
        assert.equal(answer.page?.component, answers[0].page?.component)
        assert.isNull(answer.page?.props.current_store)
        assert.notInclude(answer.markup, draft.name)
        assert.notInclude(answer.markup, suspended.name)
        assert.equal(answer.headers.get('cache-control'), answers[0].headers.get('cache-control'))
      }
    }
    for (const page of ['/checkout/complete/DN-ZZZZZZZ', '/track/DN-ZZZZZZZ']) {
      for (const root of roots) {
        assert.deepEqual(await goes(client, `${root}${page}`), { status: 302, location: page })
      }
    }
  })

  test('T-SHOP-027 a retired slug, and another case of the current one, answer 301 to the same page with its query [ADR-0017 decision 6]', async ({
    assert,
  }) => {
    const s = await store({ listed: true })
    const retired = `old-${s.slug}`
    await db
      .table('slug_redirects')
      .insert({ entity_type: 'shop', old_slug: retired, entity_id: s.shopId })
    const client = await visitor()
    for (const page of [
      `${s.product}?variant=x&b=2`,
      '/cart',
      '/checkout',
      '/track',
      '/track/DN-ZZZZZZZ',
      '/checkout/complete/DN-ZZZZZZZ',
    ]) {
      for (const slug of [retired, s.slug.toUpperCase()]) {
        assert.deepEqual(
          await goes(client, `/shops/${slug}${page}`),
          { status: 301, location: `${s.root}${page}` },
          `/shops/${slug}${page}`
        )
      }
    }
  })

  test('T-SHOP-027 a product is on the page of its own store only, with one canonical address [ADR-0017 decision 8, AC-FR-SHOP-016-4]', async ({
    assert,
  }) => {
    const s = await store({ listed: true })
    const other = await activeShop()
    await listed(other, { title: 'Of the other store' })
    const client = await visitor()
    const canonical = async (path: string) => {
      const view = await open(client, path)
      assert.equal(view.status, 200, path)
      return { to: view.page?.props.seo.canonical, robots: view.headers.get('x-robots-tag') }
    }
    // Its 404 page is in the store too: it searches there and leads back to it.
    const missing = await open(client, `/shops/${other.slug}${s.product}`)
    assert.equal(missing.status, 404)
    assert.include(missing.markup, `action="/shops/${other.slug}/products"`)
    assert.notMatch(missing.markup, /(?:action|href)="\/(?:search)?"/)

    const market = { to: `${appUrl}${s.product}`, robots: null }
    assert.deepEqual(await canonical(s.product), market)
    assert.deepEqual(await canonical(`${s.root}${s.product}`), market)

    await setStorefront(s.shopId, { published: true, listed: false })
    assert.deepEqual(await goes(client, `${s.product}?variant=1`), {
      status: 302,
      location: `${s.root}${s.product}?variant=1`,
    })
    assert.deepEqual(await canonical(`${s.root}${s.product}`), {
      to: `${appUrl}${s.root}${s.product}`,
      robots: 'noindex',
    })
    // An address with an old name of the product goes to the right one, in the store.
    const id = s.product.slice(s.product.lastIndexOf('-') + 1)
    assert.deepEqual(await goes(client, `${s.root}/p/old-name-${id}`), {
      status: 301,
      location: `${s.root}${s.product}`,
    })
  })

  test("T-SHOP-027 the marketplace's cart takes nothing of a store it does not list, and keeps what it had [AC-FR-SHOP-016-4, AC-FR-SHOP-016-7]", async ({
    assert,
  }) => {
    const s = await store({ listed: true })
    const client = await visitor()
    assert.equal(await statusOf(add(client, s)), 200)
    tokenOf(client)
    await setStorefront(s.shopId, { published: true, listed: false })
    const refused = await add(client, s)
    assert.equal(refused.status, 404, refused.text)
    assert.equal(refused.body.code, 'NOT_FOUND')
    const cart = await call(client, 'GET', '/api/v1/cart')
    assert.equal(cart.body.data.item_count, 1)
    assert.deepEqual(cart.body.data.notices, [])
    assert.equal(await statusOf(add(client, s, s.slug)), 200, 'by its link it still sells')
  })

  test("T-SHOP-027 a store's cart, checkout and tracking are as private as the marketplace's [T-SEC-043, ADR-0017 decision 8]", async ({
    assert,
  }) => {
    const s = await store({ listed: true })
    const client = await visitor()
    // Nothing to buy: back to this store's cart.
    assert.deepEqual(await goes(client, `${s.root}/checkout`), {
      status: 302,
      location: `${s.root}/cart`,
    })
    const order = await placed(client, s, true)
    assert.equal(await statusOf(add(client, s, s.slug)), 200)
    for (const [page, encrypted] of [
      ['/cart', false],
      ['/checkout', true],
      ['/track', true],
      [`/track/${order.number}`, true],
      [`/checkout/complete/${order.number}`, true],
    ] as const) {
      const view = await open(client, `${s.root}${page}`)
      assert.equal(view.status, 200, page)
      assert.equal(view.headers.get('x-robots-tag'), 'noindex', page)
      assert.match(view.headers.get('cache-control') ?? '', /no-store/, page)
      assert.equal(view.page?.encryptHistory ?? false, encrypted, page)
    }
  })

  test('T-SHOP-027 a checkout speaks only of an order from the same checkout [AC-J05-12, T-SEC-001]', async ({
    assert,
  }) => {
    const s = await store({ listed: true })
    const other = await store({ listed: true })
    const client = await visitor()
    const market = await placed(client, s, false)
    const own = await placed(client, s, true)
    const old = await insertGuestOrder({ placed_at: new Date(Date.now() - 60_000) })
    const numbers = [market.number, own.number, old.number]
    const latest = async (shopId: string | null, held = numbers) => {
      const found = await recentPlacedOrder({ kind: 'guest', numbers: held }, { shopId })
      return found?.number ?? null
    }
    assert.equal(await latest(null), market.number)
    assert.equal(await latest(s.shopId), own.number)
    assert.isNull(await latest(other.shopId))
    // An order from before the channel was recorded came from the one checkout there was.
    assert.equal(await latest(null, [old.number, own.number]), old.number)
    assert.isNull(await latest(s.shopId, [old.number]))

    const recovered = async (path: string) => {
      const { page } = await open(client, path)
      return page?.props.placed_order?.number ?? null
    }
    assert.equal(await recovered(`${s.root}/checkout`), own.number)
    assert.equal(await recovered('/checkout'), market.number)
    assert.deepEqual(await goes(client, `${other.root}/checkout`), {
      status: 302,
      location: `${other.root}/cart`,
    })
  })
})
