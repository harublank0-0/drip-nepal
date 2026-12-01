// The guest cart that the Lighthouse run measures `/cart` and `/checkout` with
// (T-PERF-003, docs/08 §10.1, docs/12 §9 part 4; R1-S part 4g-iii-b). Node
// built-ins only, and nothing runs on import: scripts/run_lighthouse.mjs calls
// `makeCart`, and tests/unit/scripts/lighthouse_cart.spec.ts calls the pieces.
//
// A browser makes a guest cart in three steps, and so does `makeCart`:
//   1. GET a page (the product page), which sets the session cookie and the
//      `XSRF-TOKEN` cookie;
//   2. read a variant that can be bought from the page's Inertia props, the
//      `<script data-page="app" type="application/json">` the server renders
//      (`product.variants[]`: `id`, `in_stock`, `available_capped`);
//   3. POST `/api/v1/cart/items` (`addCartItem`) with `X-XSRF-TOKEN`, the
//      decoded `XSRF-TOKEN` cookie, as the API client sends it; the answer sets
//      the `dripnepal_cart` cookie.
// The cookies it holds then are the `Cookie` header Lighthouse sends with every
// request of the page load (`--extra-headers`). The cart is the product's
// first buyable variant, one unit.

const CART_COOKIE = 'dripnepal_cart'
const XSRF_COOKIE = 'XSRF-TOKEN'
const TIMEOUT_MS = 30_000

// The Inertia page object of a server-rendered answer, or null (the JSON escapes `<`).
export function pageOf(html) {
  const json = /<script data-page="app" type="application\/json">([^<]*)<\/script>/.exec(html)?.[1]
  if (json === undefined) return null
  try {
    return JSON.parse(json)
  } catch {
    return null
  }
}

// The first variant of the product page that can be bought: in stock, with at least one available.
export function buyableVariantId(html) {
  const variants = pageOf(html)?.props?.product?.variants
  if (!Array.isArray(variants)) return null
  const found = variants.find(
    (variant) =>
      variant !== null &&
      typeof variant === 'object' &&
      typeof variant.id === 'string' &&
      variant.id !== '' &&
      variant.in_stock === true &&
      Number(variant.available_capped) >= 1
  )
  return found?.id ?? null
}

// Keeps the cookies an answer sets, name to value as sent (still URL-encoded); one that is expired or empty is dropped.
export function remember(jar, response) {
  for (const line of response.headers.getSetCookie()) {
    const pair = line.split(';', 1)[0]
    const at = pair.indexOf('=')
    if (at <= 0) continue
    const name = pair.slice(0, at).trim()
    const value = pair.slice(at + 1).trim()
    const gone =
      value === '' || /;\s*max-age=0\b/i.test(line) || /;\s*expires=[^;]*\b1970\b/i.test(line)
    if (gone) jar.delete(name)
    else jar.set(name, value)
  }
}

// The `Cookie` header of everything held.
export const cookieHeader = (jar) => [...jar].map(([name, value]) => `${name}=${value}`).join('; ')

const failed = (reason) => ({ ok: false, reason })

/*
 * Makes the cart through the app at `origin` (the gzip proxy of the Lighthouse
 * run, or the app itself) with the product page at `productPath`. It answers
 * `{ ok: true, cookie, secrets }` (the `Cookie` header, and the cookie values in it, which
 * the caller scrubs from the reports) or `{ ok: false, reason }`, and never throws: the
 * Lighthouse script is report-only, so a cart that cannot be made skips the two pages
 * that need one, and does not fail the other measurements.
 */
export async function makeCart(origin, productPath) {
  const jar = new Map()
  async function send(path, init = {}) {
    const headers = { ...init.headers }
    if (jar.size > 0) headers.Cookie = cookieHeader(jar)
    const response = await fetch(new URL(path, origin), {
      ...init,
      headers,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    remember(jar, response)
    return response
  }
  try {
    const page = await send(productPath, { headers: { Accept: 'text/html' } })
    if (!page.ok) return failed(`the product page answered ${page.status}`)
    const variantId = buyableVariantId(await page.text())
    if (variantId === null) return failed('the product page offers no variant that can be bought')
    const token = jar.get(XSRF_COOKIE)
    if (token === undefined) return failed(`the product page set no ${XSRF_COOKIE} cookie`)
    const added = await send('/api/v1/cart/items', {
      method: 'POST',
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        // The API client sends the cookie's value decoded.
        'X-XSRF-TOKEN': decodeURIComponent(token),
      },
      body: JSON.stringify({ variant_id: variantId, quantity: 1 }),
    })
    if (!added.ok) return failed(`addCartItem answered ${added.status}`)
    if (!jar.has(CART_COOKIE)) return failed(`addCartItem set no ${CART_COOKIE} cookie`)
    return {
      ok: true,
      cookie: cookieHeader(jar),
      secrets: [...jar.values()].filter((value) => value.length >= 8),
    }
  } catch (error) {
    return failed(error instanceof Error ? error.message : String(error))
  }
}
