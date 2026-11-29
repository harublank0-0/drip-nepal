import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { checkoutProp } from '#middleware/inertia_middleware'
import {
  CHECKOUT_STATUS_RETRY_MS,
  CHECKOUT_STATUS_TTL_MS,
  checkoutStatus,
  resetCheckoutStatusCache,
} from '#modules/platform/settings'
import { testBrowser } from '#tests/support/browser'
import { captureLogs } from '#tests/support/logs'

/*
 * T-OPS-021, the banner part (docs/08 §2.7 "Kill-switch banner", §4.3
 * `SiteBanner`; 01 FR-ADM-010, AC-FR-ADM-010-1; 02 AC-J00-11; docs/04a
 * §15.1 `checkout_enabled` and `maintenance_banner`; R1-S part 4b). The 503
 * parts come with `quoteCheckout` and `placeOrder` (parts 4e and 4f), and
 * the checkout page's part with part 4g.
 *
 * - While `checkout_enabled` is off, every storefront page (the home page, an
 *   audience page, a category, the search) shows the `maintenance_banner`
 *   text in a polite `status` between the header and the main content, and
 *   its shared prop `checkout` is `{ enabled: false, banner }`; the text is
 *   shown as text, never as markup. With an empty text the page shows the
 *   catalog's default message, and the prop's `banner` is null.
 * - While checkout is on there is no banner, whatever text the setting holds.
 * - The status is read through a 30-second cache per process, so a change
 *   shows within 60 seconds without a query on every page: a change is not
 *   seen before the cache is reset or expires, and is seen at once after
 *   either; a missing or malformed setting means enabled with no text.
 * - A failed read never reaches the page: it serves the last status read
 *   successfully, even when that has expired (a switch that was off stays
 *   off through an outage), or checkout enabled with no banner when none
 *   was read. The answer holds for 5 seconds, with no new read meanwhile, and
 *   then the read is tried again; the failure is logged once per window, by
 *   the error's class and SQLSTATE code only.
 *
 * The cache is per process and outlives a test's rolled-back transaction, so
 * each test resets it before and after, and every spec that changes a
 * setting must do the same.
 */

const DEFAULT_MESSAGE = 'Ordering is paused right now. You can still browse, and your cart is kept.'
const PAGES = ['/', '/men', '/c/t-shirts', '/search']

const setSetting = (key: string, value: unknown) =>
  db.rawQuery(
    `INSERT INTO platform_settings (key, value) VALUES (?, ?::jsonb)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [key, JSON.stringify(value)]
  )

type Page = { component: string; props: Record<string, unknown> }

async function storefrontPage(path: string) {
  const response = await testBrowser().request(path, { headers: { Accept: 'text/html' } })
  const html = await response.text()
  const json = /<script data-page="app" type="application\/json">([^<]*)<\/script>/.exec(html)?.[1]
  // The rendered markup only: the page's props travel in the HTML too, as JSON.
  const markup = html
    .replaceAll(/<script[\s\S]*?<\/script>/g, '')
    .replaceAll(/data-page="[^"]*"/g, '')
  return { status: response.status, markup, page: JSON.parse(json ?? 'null') as Page | null }
}

// The part of the page between the end of the header and the start of the main content.
function belowHeader(markup: string) {
  return markup.slice(markup.indexOf('</header>') + '</header>'.length, markup.indexOf('<main'))
}

// Runs `run` with the clock 31 seconds on, so the 30-second cache has expired.
async function afterTheCacheExpires<T>(run: () => Promise<T>) {
  const real = Date.now
  Date.now = () => real() + CHECKOUT_STATUS_TTL_MS + 1000
  try {
    return await run()
  } finally {
    Date.now = real
  }
}

// A clock the test moves: `Date.now` reads it until `restore` is called.
function fakeClock() {
  const real = Date.now
  let offset = 0
  Date.now = () => real() + offset
  return {
    advance: (ms: number) => {
      offset += ms
    },
    restore: () => {
      Date.now = real
    },
  }
}

/*
 * Makes every read of the settings fail with SQLSTATE 57P01 until `restore` is called, as a
 * broken database would, and counts the attempts. The message could quote a value or an address;
 * the log must carry neither.
 */
function failReads() {
  const own = Object.hasOwn(db, 'connection')
  const original = db.connection
  const state = { reads: 0 }
  db.connection = (() => {
    state.reads += 1
    throw Object.assign(new Error('could not connect to 10.0.0.7 as app'), { code: '57P01' })
  }) as typeof db.connection
  return {
    state,
    restore: () => {
      if (own) db.connection = original
      else Reflect.deleteProperty(db, 'connection')
    },
  }
}

const FAILURE = 'platform.checkout_status_failed'

test.group('T-OPS-021 the kill-switch banner', (group) => {
  group.each.setup(() => {
    resetCheckoutStatusCache()
    return () => resetCheckoutStatusCache()
  })

  test('T-OPS-021 with checkout off, every storefront page shows the banner text below the header [AC-FR-ADM-010-1, AC-J00-11]', async ({
    assert,
  }) => {
    const text = 'Checkout is paused while we fix a problem. Back by 5 pm.'
    await setSetting('checkout_enabled', false)
    await setSetting('maintenance_banner', text)
    for (const path of PAGES) {
      const { status, markup, page } = await storefrontPage(path)
      assert.equal(status, 200, path)
      assert.deepEqual(page?.props.checkout, { enabled: false, banner: text }, path)
      const between = belowHeader(markup)
      assert.include(between, text, path)
      assert.match(between, /role="status"/, path)
      assert.notInclude(between, DEFAULT_MESSAGE, path)
      // Once, and only below the header.
      assert.lengthOf(markup.split(text), 2, path)
    }
  })

  test('T-OPS-021 the banner text is shown as text, not as markup', async ({ assert }) => {
    await setSetting('checkout_enabled', false)
    await setSetting('maintenance_banner', '<b>Back soon</b> & <script>alert(1)</script>')
    const { markup } = await storefrontPage('/')
    const between = belowHeader(markup)
    assert.include(between, '&lt;b&gt;Back soon&lt;/b&gt;')
    assert.notInclude(between, '<b>')
    assert.notInclude(between, '<script>')
  })

  test('T-OPS-021 with checkout off and no text, the page shows the default message from the catalog', async ({
    assert,
  }) => {
    await setSetting('checkout_enabled', false)
    await setSetting('maintenance_banner', '')
    for (const path of PAGES) {
      const { markup, page } = await storefrontPage(path)
      assert.deepEqual(page?.props.checkout, { enabled: false, banner: null }, path)
      assert.include(belowHeader(markup), DEFAULT_MESSAGE, path)
    }
    // Spaces alone are no text either.
    resetCheckoutStatusCache()
    await setSetting('maintenance_banner', '   ')
    const { markup, page } = await storefrontPage('/')
    assert.deepEqual(page?.props.checkout, { enabled: false, banner: null })
    assert.include(belowHeader(markup), DEFAULT_MESSAGE)
  })

  test('T-OPS-021 with checkout on there is no banner, whatever text the setting holds', async ({
    assert,
  }) => {
    for (const path of PAGES) {
      const { markup, page } = await storefrontPage(path)
      assert.deepEqual(page?.props.checkout, { enabled: true, banner: null }, path)
      assert.notInclude(belowHeader(markup), 'role="status"', path)
      assert.notInclude(markup, DEFAULT_MESSAGE, path)
    }
    resetCheckoutStatusCache()
    await setSetting('maintenance_banner', 'An old notice that nobody removed.')
    const { markup, page } = await storefrontPage('/')
    assert.equal((page?.props.checkout as { enabled: boolean }).enabled, true)
    assert.notInclude(markup, 'An old notice that nobody removed.')
    assert.notInclude(belowHeader(markup), 'role="status"')
  })

  test('T-OPS-021 a change shows once the cache is reset or has expired, and not before', async ({
    assert,
  }) => {
    const before = await storefrontPage('/')
    assert.notInclude(belowHeader(before.markup), DEFAULT_MESSAGE)

    // The 30-second cache still holds the read: the change is not seen yet.
    await setSetting('checkout_enabled', false)
    const cached = await storefrontPage('/')
    assert.notInclude(belowHeader(cached.markup), DEFAULT_MESSAGE)

    // After the reset, at once.
    resetCheckoutStatusCache()
    const reset = await storefrontPage('/')
    assert.include(belowHeader(reset.markup), DEFAULT_MESSAGE)

    // And the other way, through the clock instead of the reset.
    await setSetting('checkout_enabled', true)
    const stillCached = await storefrontPage('/')
    assert.include(belowHeader(stillCached.markup), DEFAULT_MESSAGE)
    const expired = await afterTheCacheExpires(() => storefrontPage('/'))
    assert.notInclude(belowHeader(expired.markup), DEFAULT_MESSAGE)
  })

  test('T-OPS-021 the status is read once per 30 seconds, trimmed, and a missing setting means enabled', async ({
    assert,
  }) => {
    await db
      .from('platform_settings')
      .whereIn('key', ['checkout_enabled', 'maintenance_banner'])
      .delete()
    assert.deepEqual(await checkoutStatus(), { enabled: true, banner: '' })

    await setSetting('checkout_enabled', false)
    await setSetting('maintenance_banner', '  Back at 5 pm  ')
    // Cached: the rows changed under it.
    assert.deepEqual(await checkoutStatus(), { enabled: true, banner: '' })
    resetCheckoutStatusCache()
    assert.deepEqual(await checkoutStatus(), { enabled: false, banner: 'Back at 5 pm' })

    // Concurrent callers share one read.
    resetCheckoutStatusCache()
    const [first, second] = await Promise.all([checkoutStatus(), checkoutStatus()])
    assert.strictEqual(first, second)
  })

  test('T-OPS-021 a failed read with nothing read yet shows no banner, and logs the class and SQLSTATE only', async ({
    assert,
  }) => {
    // The switch is off, but nothing has read it.
    await setSetting('checkout_enabled', false)
    const failing = failReads()
    try {
      let shown: Awaited<ReturnType<typeof checkoutProp>> | null = null
      const lines = await captureLogs(async () => {
        shown = await checkoutProp()
      })
      assert.deepEqual(shown, { enabled: true, banner: null })
      const failures = lines.filter((line) => line.fields.event === FAILURE)
      assert.lengthOf(failures, 1)
      assert.equal(failures[0].level, 'error')
      assert.deepEqual(failures[0].fields, {
        event: FAILURE,
        error_class: 'Error',
        sql_state: '57P01',
      })
      assert.notInclude(JSON.stringify(failures), '10.0.0.7')
      assert.equal(failing.state.reads, 1)
    } finally {
      failing.restore()
    }
  })

  test('T-OPS-021 with the switch off and cached, an expired cache and a failing read still show the banner', async ({
    assert,
  }) => {
    await setSetting('checkout_enabled', false)
    await setSetting('maintenance_banner', 'Back at 5 pm')
    const off = { enabled: false, banner: 'Back at 5 pm' }
    assert.deepEqual(await checkoutProp(), off)

    const clock = fakeClock()
    const failing = failReads()
    try {
      clock.advance(CHECKOUT_STATUS_TTL_MS + 1000)
      // The cache has expired, so a read is tried; it fails, and the last status is served.
      assert.deepEqual(await checkoutProp(), off)
      assert.equal(failing.state.reads, 1)
    } finally {
      failing.restore()
      clock.restore()
    }
  })

  test('T-OPS-021 after a failed read there is no new read for 5 seconds; the failure is logged once per window; then it is tried again', async ({
    assert,
  }) => {
    await setSetting('checkout_enabled', false)
    await setSetting('maintenance_banner', 'Back at 5 pm')
    const clock = fakeClock()
    const failing = failReads()
    try {
      const lines = await captureLogs(async () => {
        assert.deepEqual(await checkoutProp(), { enabled: true, banner: null })
        assert.equal(failing.state.reads, 1)
        // Inside the window: no query, the same answer.
        assert.deepEqual(await checkoutProp(), { enabled: true, banner: null })
        clock.advance(CHECKOUT_STATUS_RETRY_MS - 1000)
        assert.deepEqual(await checkoutProp(), { enabled: true, banner: null })
        assert.equal(failing.state.reads, 1, 'no read inside the window')
        // Past it, the read is tried again, fails again and opens a new window.
        clock.advance(1001)
        assert.deepEqual(await checkoutProp(), { enabled: true, banner: null })
        assert.equal(failing.state.reads, 2)
        assert.deepEqual(await checkoutProp(), { enabled: true, banner: null })
        assert.equal(failing.state.reads, 2)
      })
      assert.lengthOf(
        lines.filter((line) => line.fields.event === FAILURE),
        2,
        'one line per window, not per page'
      )

      // The database is back: the next window's read sees the setting, and it is cached.
      failing.restore()
      clock.advance(CHECKOUT_STATUS_RETRY_MS + 1)
      assert.deepEqual(await checkoutProp(), { enabled: false, banner: 'Back at 5 pm' })
      assert.deepEqual(await checkoutStatus(), { enabled: false, banner: 'Back at 5 pm' })
    } finally {
      failing.restore()
      clock.restore()
    }
  })
})
