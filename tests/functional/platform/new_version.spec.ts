import { test } from '@japa/runner'
import { testBrowser } from '#tests/support/browser'
import type { Page } from '#tests/support/inertia_pages'

/*
 * T-UI-084 (docs/08 §8.4), the server's half: a page of an older version of the site that reloads
 * some of its props is answered 409, with the address and with the new version, which is what
 * tells Inertia that the version changed and not that the page moved. Without the second header
 * the page would load itself, and what was typed on it would be lost.
 */
test('T-UI-084 a partial reload from an older version is answered 409 with the new version', async ({
  assert,
}) => {
  const browser = testBrowser()
  const first = await browser.request('/login', { headers: { Accept: 'text/html' } })
  const json = /<script data-page="app" type="application\/json">([^<]*)<\/script>/.exec(
    await first.text()
  )?.[1]
  const page = JSON.parse(json ?? 'null') as Page & { version: string }
  const reload = (version: string) =>
    browser.request('/login', {
      headers: {
        'Accept': 'text/html, application/xhtml+xml',
        'X-Requested-With': 'XMLHttpRequest',
        'X-Inertia': 'true',
        'X-Inertia-Version': version,
        'X-Inertia-Partial-Component': page.component,
        'X-Inertia-Partial-Data': 'cart_count',
      },
    })

  const same = await reload(page.version)
  assert.equal(same.status, 200)

  const older = await reload('an-older-version')
  assert.equal(older.status, 409)
  assert.equal(
    new URL(older.headers.get('x-inertia-location') ?? '', 'http://x').pathname,
    '/login'
  )
  assert.equal(older.headers.get('x-inertia-version'), page.version)
})
