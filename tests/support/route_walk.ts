import router from '@adonisjs/core/services/router'
import type { Browser } from '#tests/support/browser'

/*
 * Every seller and every admin route of the router, API and page, for the tests that docs/07 §4.9
 * generates from the route list (T-SEC-001, T-SEC-030, T-SEC-031). A new route is in them by itself.
 * Not the routes that a test registers (`__test__`): they stay in the router for the whole run.
 */
export type WalkedRoute = { name: string; method: string; pattern: string; page: boolean }

const walk = (api: string, page: string): WalkedRoute[] =>
  Object.values(router.toJSON())
    .flat()
    .filter(({ pattern }) =>
      [api, page].some((at) => pattern === at || pattern.startsWith(`${at}/`))
    )
    .filter(({ pattern }) => !pattern.includes('/__test__/'))
    .map((route) => ({
      name: route.name ?? `${route.methods.join()} ${route.pattern}`,
      method: route.methods.find((method) => method !== 'HEAD')!,
      pattern: route.pattern,
      page: !route.pattern.startsWith('/api/'),
    }))

export const sellerRoutes = () => walk('/api/v1/seller/shops/:shopSlug', '/seller/:shopSlug')
export const adminRoutes = () => walk('/api/v1/admin', '/admin')

// The path of `route` with its parameters filled in. One without a value fails the test.
export function fillPath(route: WalkedRoute, params: Record<string, string>) {
  return route.pattern.replace(/:([A-Za-z]+)/g, (_, name: string) => {
    if (!params[name]) throw new Error(`no value for :${name} of ${route.name}`)
    return encodeURIComponent(params[name])
  })
}

// A request to a route as its client sends it: JSON for the API, a first visit for a page.
export async function requestRoute(
  browser: Browser,
  route: WalkedRoute,
  params: Record<string, string>,
  sent: { body?: unknown; headers?: Record<string, string> } = {}
) {
  const accept = route.page ? 'text/html' : 'application/json'
  const response = await browser.request(fillPath(route, params), {
    method: route.method,
    headers: { 'Accept': accept, 'Content-Type': 'application/json', ...sent.headers },
    body: route.method === 'GET' ? undefined : JSON.stringify(sent.body ?? {}),
  })
  const text = await response.text()
  const json = (response.headers.get('content-type') ?? '').includes('json')
  return { status: response.status, text, body: json && text ? JSON.parse(text) : null }
}
