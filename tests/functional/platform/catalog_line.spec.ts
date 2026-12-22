import { test } from '@japa/runner'
import router from '@adonisjs/core/services/router'
import db from '@adonisjs/lucid/services/db'
import {
  CATALOG_PLACES,
  CATALOG_RETRY_AFTER_SECONDS,
  CATALOG_ROUTES,
  catalogLine,
} from '#middleware/catalog_line_middleware'
import { setTrackerTransport } from '#exceptions/tracker'
import { testBrowser } from '#tests/support/browser'
import { forgetMade, placedGuestOrder } from '#tests/support/checkout'
import { guest, randomIPv4 } from '#tests/support/identity'
import { visit } from '#tests/support/inertia_pages'
import { useJobBoss } from '#tests/support/jobs'
import { until } from '#tests/support/live'
import { captureLogs } from '#tests/support/logs'

/*
 * T-SEC-024, the catalog-read cap over HTTP (docs/07 TM-24; docs/06 §5.2, §5.4; docs/08 §8.3):
 * with every place of the line taken, a catalog page, a client-side visit and `listProducts` are
 * turned away after the wait, without a session, while an order goes through. The tests take the
 * places themselves: the HTTP server of a test run is this process.
 */

// Takes every place, runs `run`, and gives the places back.
async function whileFull(run: () => Promise<void>) {
  const places = await Promise.all(
    Array.from({ length: CATALOG_PLACES }, () => catalogLine.enter())
  )
  try {
    await run()
  } finally {
    for (const leave of places) leave?.()
  }
}

async function sessions() {
  const row = await db.from('sessions').count('* as n').firstOrFail()
  return Number(row.n)
}

test.group('T-SEC-024 the catalog line over HTTP', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.teardown(async ({ context }) => {
    await forgetMade()
    context.assert.deepEqual([catalogLine.inside, catalogLine.waiting], [0, 0])
  })

  test('every catalog page stands in the line, under the name its route has', ({ assert }) => {
    const routes = Object.values(router.toJSON()).flat()
    const names = new Set(routes.map((route) => route.name))
    for (const name of CATALOG_ROUTES) assert.isTrue(names.has(name), `${name} is no route`)
    // The routes of the storefront's catalog controllers, whatever they are called.
    const catalog = routes.filter((route) =>
      /^\/(?:c\/|p\/|search$|men|women|$)/.test(route.pattern)
    )
    assert.isAbove(catalog.length, 5)
    for (const route of catalog) {
      assert.isTrue(CATALOG_ROUTES.has(route.name ?? ''), `${route.pattern} is not in the line`)
    }
  })

  test('turned away: the busy page, the same as a visit, and the problem of listProducts', async ({
    assert,
  }) => {
    const client = await guest(randomIPv4())
    // Reads the version of the build, so the visit below makes one request.
    await visit(client, '/login')
    const tracked: unknown[] = []
    setTrackerTransport({ capture: (event) => void tracked.push(event) })
    const before = await sessions()
    const lines = await captureLogs(async () => {
      await whileFull(async () => {
        const [page, visited, problem] = await Promise.all([
          testBrowser().request('/', { headers: { Accept: 'text/html' } }),
          visit(client, '/men'),
          testBrowser().request('/api/v1/catalog/products', {}),
        ])
        for (const response of [page, visited, problem]) {
          assert.equal(response.status, 503)
          assert.equal(response.headers.get('retry-after'), String(CATALOG_RETRY_AFTER_SECONDS))
          assert.isNull(response.headers.get('set-cookie'))
          assert.include(response.headers.get('cache-control') ?? '', 'no-store')
        }
        const html = await page.text()
        assert.include(html, 'We are very busy right now')
        assert.notInclude(html, 'something went wrong')
        assert.equal(visited.page.component, 'errors/busy')
        const body = await problem.json()
        assert.containsSubset(body, { code: 'SERVICE_BUSY', status: 503 })
      })
    }).finally(() => {
      setTrackerTransport(null)
    })
    assert.equal(await sessions(), before)
    assert.lengthOf(tracked, 0)
    const errors = lines.filter((line) => line.message === 'http.error')
    assert.deepEqual(
      errors.map((line) => [line.level, line.fields.problem_code]),
      Array.from({ length: 3 }, () => ['warn', 'SERVICE_BUSY'])
    )
  })

  test('a full line leaves the cart and an order alone', async ({ assert }) => {
    await whileFull(async () => {
      // From a browser with an empty cart to the placed order.
      const placed = await placedGuestOrder()
      assert.exists(placed)
      const cart = await testBrowser().request('/cart', {
        headers: { 'Accept': 'text/html', 'X-Forwarded-For': randomIPv4() },
      })
      assert.equal(cart.status, 200)
      assert.equal(catalogLine.waiting, 0)
    })
  })

  test('a visitor who left while waiting gets no page made, and the place goes on', async ({
    assert,
  }) => {
    const lines = await captureLogs(async (written) => {
      const places = await Promise.all(
        Array.from({ length: CATALOG_PLACES }, () => catalogLine.enter())
      )
      try {
        const left = new AbortController()
        const visitor = testBrowser()
          .request('/', { headers: { Accept: 'text/html' }, signal: left.signal })
          .catch(() => null)
        assert.isTrue(await until(() => catalogLine.waiting === 1, 900))
        left.abort()
        assert.isNull(await visitor)
        // The server learns of a closed connection a moment later.
        await new Promise((resolve) => setTimeout(resolve, 300))
      } finally {
        for (const leave of places) leave?.()
      }
      const logged = () => written.some((line) => line.message === 'http.request')
      assert.isTrue(await until(logged, 5_000))
    })
    const access = lines.filter((line) => line.message === 'http.request')
    assert.deepEqual(
      access.map((line) => [line.fields.route_name, line.fields.status]),
      [['home', 499]]
    )
  })

  test('a page that is not found gives its place back', async ({ assert }) => {
    for (let time = 0; time <= CATALOG_PLACES; time += 1) {
      const response = await testBrowser().request('/c/no-such-category', {
        headers: { Accept: 'text/html' },
      })
      assert.equal(response.status, 404)
    }
  })
})
