import { test } from '@japa/runner'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

/*
 * T-PERF-003: the guest cart that the Lighthouse run measures `/cart` and
 * `/checkout` with (scripts/lighthouse_cart.mjs; docs/08 §10.1, docs/12 §9 part 4;
 * R1-S part 4g-iii-b). The script's pure pieces (the variant it reads from the
 * product page's Inertia props, the cookie jar) and `makeCart` against a fake
 * shop on a local port, which answers the way the app does: the product page sets
 * the session and `XSRF-TOKEN` cookies, `addCartItem` wants `X-XSRF-TOKEN` to be
 * the decoded cookie and sets `dripnepal_cart`. A cart that cannot be made is an
 * answer, never an exception, so the report-only run skips the two pages and
 * measures the others. Lighthouse itself is not run: the CI job's table is its
 * evidence (docs/10 §5.1).
 */
type Jar = Map<string, string>
type Made = { ok: true; cookie: string; secrets: string[] } | { ok: false; reason: string }
type CartScript = {
  pageOf(html: string): { component?: string; props?: Record<string, unknown> } | null
  buyableVariantId(html: string): string | null
  remember(jar: Jar, response: { headers: { getSetCookie(): string[] } }): void
  cookieHeader(jar: Jar): string
  makeCart(origin: string, productPath: string): Promise<Made>
}

// A dynamic import by URL: the script is plain JavaScript, with no declaration file.
const script = (await import(
  pathToFileURL(join(process.cwd(), 'scripts', 'lighthouse_cart.mjs')).href
)) as CartScript

const PRODUCT = '/p/field-tee-abcd1234'
const SESSION = 'session-value-123456'
// What the API client sends is the cookie's value decoded.
const TOKEN = 'tok/en==12345'
const CART = 'cart-token-1234567890'

type Variant = { id: string; in_stock: boolean; available_capped: number }
const SOLD_OUT: Variant = { id: 'v-sold-out', in_stock: false, available_capped: 0 }
const BUYABLE: Variant = { id: 'v-buyable', in_stock: true, available_capped: 3 }

// The server-rendered page: the Inertia page object travels in a script tag, with `<` escaped.
const pageHtml = (variants: unknown) =>
  `<!doctype html><html><body><div id="app"></div><script data-page="app" type="application/json">${JSON.stringify(
    { component: 'storefront/product', props: { product: { variants } } }
  ).replaceAll('<', '\\u003c')}</script></body></html>`

type Options = {
  variants?: unknown
  xsrfCookie?: boolean
  cartStatus?: number
  cartCookie?: boolean
}
type Seen = { cookie?: string; token?: string; body: unknown }

// A fake shop on a free port; `run` gets its origin and what the cart call carried.
async function withShop<T>(options: Options, run: (origin: string, seen: Seen[]) => Promise<T>) {
  const seen: Seen[] = []
  const server: Server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => {
      if (request.method === 'GET' && request.url === PRODUCT) {
        const cookies = [`adonis-session=${SESSION}; Path=/; HttpOnly`]
        if (options.xsrfCookie !== false) {
          cookies.push(`XSRF-TOKEN=${encodeURIComponent(TOKEN)}; Path=/`)
        }
        response.writeHead(200, { 'Content-Type': 'text/html', 'Set-Cookie': cookies })
        response.end(pageHtml(options.variants ?? [SOLD_OUT, BUYABLE]))
        return
      }
      if (request.method === 'POST' && request.url === '/api/v1/cart/items') {
        const token = request.headers['x-xsrf-token']
        seen.push({
          cookie: request.headers.cookie,
          token: typeof token === 'string' ? token : undefined,
          body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
        })
        const status = options.cartStatus ?? 201
        const headers: Record<string, string | string[]> = {
          'Content-Type': 'application/json',
        }
        if (status < 300 && options.cartCookie !== false) {
          headers['Set-Cookie'] = [`dripnepal_cart=${CART}; Path=/; HttpOnly; SameSite=Lax`]
        }
        response.writeHead(status, headers)
        response.end('{}')
        return
      }
      response.writeHead(404)
      response.end()
    })
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  try {
    const { port } = server.address() as AddressInfo
    return await run(`http://127.0.0.1:${port}`, seen)
  } finally {
    await new Promise<void>((done) => server.close(() => done()))
  }
}

const cookiesOf = (...lines: string[]) => ({ headers: { getSetCookie: () => lines } })

test.group('T-PERF-003 the variant read from the product page', () => {
  test('T-PERF-003 the first variant in stock with a unit available is the one bought', ({
    assert,
  }) => {
    assert.equal(
      script.buyableVariantId(pageHtml([SOLD_OUT, BUYABLE, { ...BUYABLE, id: 'v2' }])),
      'v-buyable'
    )
  })

  test('T-PERF-003 no variant is bought when none is in stock, or the props are not a product page', ({
    assert,
  }) => {
    assert.isNull(script.buyableVariantId(pageHtml([SOLD_OUT])))
    assert.isNull(script.buyableVariantId(pageHtml([{ ...BUYABLE, available_capped: 0 }])))
    assert.isNull(script.buyableVariantId(pageHtml([{ ...BUYABLE, in_stock: 'yes' }])))
    assert.isNull(script.buyableVariantId(pageHtml([{ in_stock: true, available_capped: 2 }])))
    assert.isNull(script.buyableVariantId(pageHtml([])))
    assert.isNull(script.buyableVariantId(pageHtml(null)))
    assert.isNull(script.buyableVariantId('<html><body>no page data</body></html>'))
    assert.isNull(
      script.buyableVariantId('<script data-page="app" type="application/json">{oops</script>')
    )
  })

  test('T-PERF-003 the page object of an answer is read, or null', ({ assert }) => {
    assert.equal(script.pageOf(pageHtml([BUYABLE]))?.component, 'storefront/product')
    assert.isNull(script.pageOf('<p>nothing</p>'))
  })
})

test.group('T-PERF-003 the cookie jar', () => {
  test('T-PERF-003 the cookies an answer sets are kept as sent, and sent back as one header', ({
    assert,
  }) => {
    const jar: Jar = new Map()
    script.remember(
      jar,
      cookiesOf('adonis-session=abc%3D; Path=/; HttpOnly', 'XSRF-TOKEN=tok%2Fen%3D%3D; Path=/')
    )
    script.remember(jar, cookiesOf('dripnepal_cart=cart==; Path=/; Max-Age=2592000'))
    assert.equal(
      script.cookieHeader(jar),
      'adonis-session=abc%3D; XSRF-TOKEN=tok%2Fen%3D%3D; dripnepal_cart=cart=='
    )
  })

  test('T-PERF-003 a later answer replaces a cookie, and an expired or empty one removes it', ({
    assert,
  }) => {
    const jar: Jar = new Map()
    script.remember(jar, cookiesOf('a=1; Path=/', 'b=2; Path=/', 'c=3; Path=/'))
    script.remember(jar, cookiesOf('a=10; Path=/'))
    script.remember(jar, cookiesOf('b=; Path=/'))
    script.remember(jar, cookiesOf('c=x; Path=/; Max-Age=0'))
    assert.equal(script.cookieHeader(jar), 'a=10')
    script.remember(jar, cookiesOf('a=y; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT'))
    assert.equal(script.cookieHeader(jar), '')
  })

  test('T-PERF-003 a line without a name is ignored', ({ assert }) => {
    const jar: Jar = new Map()
    script.remember(jar, cookiesOf('=oops', 'noequals', 'ok=1'))
    assert.equal(script.cookieHeader(jar), 'ok=1')
  })
})

test.group('T-PERF-003 making the cart through the app', () => {
  test('T-PERF-003 the product page, then addCartItem with the decoded XSRF token, make a cart with its cookies', async ({
    assert,
  }) => {
    await withShop({}, async (origin, seen) => {
      const made = await script.makeCart(origin, PRODUCT)
      assert.isTrue(made.ok)
      if (!made.ok) return
      assert.lengthOf(seen, 1)
      // The token goes decoded, and the cookies of the page with it; the body is the buyable variant, once.
      assert.equal(seen[0].token, TOKEN)
      assert.include(seen[0].cookie ?? '', `adonis-session=${SESSION}`)
      assert.include(seen[0].cookie ?? '', `XSRF-TOKEN=${encodeURIComponent(TOKEN)}`)
      assert.deepEqual(seen[0].body, { variant_id: 'v-buyable', quantity: 1 })
      // The header Lighthouse sends holds the session, the token and the cart.
      assert.include(made.cookie, `adonis-session=${SESSION}`)
      assert.include(made.cookie, `XSRF-TOKEN=${encodeURIComponent(TOKEN)}`)
      assert.include(made.cookie, `dripnepal_cart=${CART}`)
      // The values the reports are scrubbed of.
      assert.sameMembers(made.secrets, [SESSION, encodeURIComponent(TOKEN), CART])
    })
  })

  test('T-PERF-003 a product with nothing to buy makes no cart and sends nothing', async ({
    assert,
  }) => {
    await withShop({ variants: [SOLD_OUT] }, async (origin, seen) => {
      const made = await script.makeCart(origin, PRODUCT)
      assert.isFalse(made.ok)
      assert.match(made.ok ? '' : made.reason, /no variant that can be bought/)
      assert.lengthOf(seen, 0)
    })
  })

  test('T-PERF-003 a product page that sets no XSRF-TOKEN makes no cart', async ({ assert }) => {
    await withShop({ xsrfCookie: false }, async (origin, seen) => {
      const made = await script.makeCart(origin, PRODUCT)
      assert.isFalse(made.ok)
      assert.match(made.ok ? '' : made.reason, /XSRF-TOKEN/)
      assert.lengthOf(seen, 0)
    })
  })

  test('T-PERF-003 a refused addCartItem makes no cart, and says which answer', async ({
    assert,
  }) => {
    await withShop({ cartStatus: 403 }, async (origin) => {
      const made = await script.makeCart(origin, PRODUCT)
      assert.isFalse(made.ok)
      assert.match(made.ok ? '' : made.reason, /addCartItem answered 403/)
    })
  })

  test('T-PERF-003 an addCartItem that sets no cart cookie makes no cart', async ({ assert }) => {
    await withShop({ cartCookie: false }, async (origin) => {
      const made = await script.makeCart(origin, PRODUCT)
      assert.isFalse(made.ok)
      assert.match(made.ok ? '' : made.reason, /dripnepal_cart/)
    })
  })

  test('T-PERF-003 a product page that is not there makes no cart', async ({ assert }) => {
    await withShop({}, async (origin) => {
      const made = await script.makeCart(origin, '/p/missing-00000000')
      assert.isFalse(made.ok)
      assert.match(made.ok ? '' : made.reason, /the product page answered 404/)
    })
  })

  test('T-PERF-003 an app that cannot be reached is an answer, not an exception', async ({
    assert,
  }) => {
    // A port that was free a moment ago and has no server on it.
    const origin = await withShop({}, async (open) => open)
    const made = await script.makeCart(origin, PRODUCT)
    assert.isFalse(made.ok)
    assert.isString(made.ok ? '' : made.reason)
  })
})
