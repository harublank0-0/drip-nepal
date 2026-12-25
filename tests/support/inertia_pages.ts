import { testBrowser } from '#tests/support/browser'
import type { Guest } from '#tests/support/identity'

/*
 * Helpers of the page tests that read what an Inertia page carries (R1-S part 5a;
 * the same two reads as tests/functional/checkout/checkout_complete_page.spec.ts
 * makes): a page as a first visit gets it from the server, with its markup and its
 * data, and as a client-side navigation gets it, as Inertia's JSON answer. Both
 * send the client's own network as the forwarded address, so a page test
 * made from a guest's browser is that guest's.
 */
export type Page = { component: string; props: Record<string, unknown>; url: string }

export const cacheControl = (response: { headers: Headers }) =>
  response.headers.get('cache-control') ?? ''

// A page as a first visit gets it: the status, the headers, the response as it was sent (`text`), the markup without the page's data, and that data.
export async function html(client: Guest, path: string) {
  const response = await client.browser.request(path, {
    headers: { 'Accept': 'text/html', 'X-Forwarded-For': client.ip },
  })
  const text = await response.text()
  const json = /<script data-page="app" type="application\/json">([^<]*)<\/script>/.exec(text)?.[1]
  return {
    status: response.status,
    headers: response.headers,
    text,
    markup: text.replaceAll(/<script[\s\S]*?<\/script>/g, '').replaceAll(/data-page="[^"]*"/g, ''),
    page: JSON.parse(json ?? 'null') as Page | null,
  }
}

// The members every page carries, which the page's own props are not.
export const SHARED_PROPS = new Set([
  'errors',
  'flash',
  'support',
  'appUrl',
  'theme',
  'user',
  'current_staff',
  'seller_shops',
  'current_shop',
  'current_store',
  'checkout',
  'cart_count',
  'chat',
  'request_id',
])

export const ownProps = (page: Page | null) =>
  Object.fromEntries(Object.entries(page?.props ?? {}).filter(([name]) => !SHARED_PROPS.has(name)))

/*
 * The `<meta>` and `<link>` tags of a page's HTML, each as written, and the addresses its `og:url`
 * tags name (the tag that a shared link's preview is made from, T-CAT-006). A page whose address
 * holds a token (07 §3.8) must have no tag that holds it.
 */
export const headTagsOf = (text: string) => text.match(/<(?:meta|link)\b[^>]*>/g) ?? []

export const ogUrlsOf = (text: string) =>
  headTagsOf(text)
    .filter((tag) => /\bproperty="og:url"/.test(tag))
    .map((tag) => /\bcontent="([^"]*)"/.exec(tag)?.[1] ?? '')

/*
 * What a page of a first visit holds besides the address it was opened at: the response as it was
 * sent, with that address taken out wherever the page object (`data-page`) writes it, plain or
 * with its slashes escaped. The page object's `url` is the address as asked for, the same on every
 * token page (07 §3.8), and no other copy of a token may be in the HTML.
 */
export function withoutOwnAddress(view: { text: string; page: Page | null }) {
  const own = view.page?.url
  if (!own) throw new Error('the page object holds no url')
  return view.text.replaceAll(own, '').replaceAll(own.replaceAll('/', '\\/'), '')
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

// A client-side navigation to `path`: the page as Inertia's JSON answer. With `partial`, the
// reload of the props `only` of a page that shows that component.
export async function visit(
  client: Guest,
  path: string,
  partial?: { component: string; only: string[] }
) {
  const response = await client.browser.request(path, {
    headers: {
      'X-Inertia': 'true',
      'X-Inertia-Version': await versionOfBuild(),
      'X-Forwarded-For': client.ip,
      ...(partial && {
        'X-Inertia-Partial-Component': partial.component,
        'X-Inertia-Partial-Data': partial.only.join(),
      }),
    },
  })
  return {
    status: response.status,
    headers: response.headers,
    page: (await response.json()) as Page,
  }
}
