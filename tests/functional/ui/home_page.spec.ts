import { test } from '@japa/runner'
import { UserFactory } from '#database/factories/user_factory'
import { signIn, staffUser } from '#tests/support/courier_http'
import { appUrl } from '#config/storefront'
import { testBrowser, type Browser } from '#tests/support/browser'
import db from '@adonisjs/lucid/services/db'
import { resetCheckoutStatusCache } from '#modules/platform/settings'
import { activeShop, listed, valueId } from '#tests/support/listings'

/*
 * The storefront home `/` (docs/08 §2.2, §3.1; R1-S part 3d-iii-b-2), which
 * replaced the interim page of M1 part 3 in place, and where every redirect
 * after sign-in, after a verified link and away from the guest pages lands.
 * The sign-out itself is in tests/functional/identity/log_in.spec.ts.
 *
 * - T-UI-051: `/` renders on the server with its heading (for screen readers
 *   only), the hero's two links to the audience pages named by their call to
 *   action, each with its fixed campaign photo from `public/images/hero/`, the
 *   strip of three facts, the canonical URL, a link per top-level category and
 *   the three numbered steps of "How buying works"; the newest listed products,
 *   at most eight, newest first, and no row without any, the last two hidden at
 *   three columns (that no card is high priority is in
 *   `tests/unit/ui/home_grid.spec.ts`); the header's sign-out button for a
 *   signed-in user; staff whose role may open the admin pages get a link to them
 *   once the session holds fresh MFA, other roles never.
 * - T-UI-063: on `/` the header is drawn over the hero's photos; on other pages
 *   it is not; the hero's photos are served at every width their `srcset` names.
 * - T-SEC-036: the page's prop key set, the shared props and its own.
 */

const SHARED_PROPS = [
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
]

const HOME_PROPS = ['admin_link', 'new_arrivals', 'categories', 'seo']
const HERO_WIDTHS = [480, 800, 1200, 1600]

type Page = { component: string; props: Record<string, unknown> }

// The rendered markup only: the page's props travel in the HTML too, as JSON.
const markup = (html: string) =>
  html.replaceAll(/<script[\s\S]*?<\/script>/g, '').replaceAll(/data-page="[^"]*"/g, '')

// An HTML answer with its Inertia page object, whatever its status.
async function htmlPage(browser: Browser, path: string) {
  const response = await browser.request(path, { headers: { Accept: 'text/html' } })
  const html = await response.text()
  const json = /<script data-page="app" type="application\/json">([^<]*)<\/script>/.exec(html)?.[1]
  return { status: response.status, html, page: JSON.parse(json ?? 'null') as Page | null }
}

// What a screen reader reads of some markup: the text of what is not `aria-hidden`.
const spoken = (html: string) =>
  html
    .replaceAll(/<span aria-hidden="true"[^>]*>(?:<span[^>]*>[^<]*<\/span>)?<\/span>/g, '')
    .replaceAll(/<[^>]+>/g, '')
    .trim()

// The markup of the first `<tag …>…</tag>` after `from` that opens with `open`.
function between(html: string, open: string, close: string, from = 0) {
  const start = html.indexOf(open, from)
  if (start === -1) return ''
  return html.slice(start, html.indexOf(close, start) + close.length)
}

// The text of each `<p>` in some markup, in order.
const paragraphs = (html: string) =>
  [...html.matchAll(/<p[^>]*>([^<]*)<\/p>/g)].map((match) => match[1])

test.group('T-UI-063 the home hero and the header over it', () => {
  test('T-UI-063 the header is over the hero on / and on no other page', async ({ assert }) => {
    const headerOf = (html: string) => /<header[^>]*>/.exec(markup(html))?.[0] ?? ''
    const home = await htmlPage(testBrowser(), '/')
    assert.include(headerOf(home.html), 'data-over-hero')
    const listing = await htmlPage(testBrowser(), '/men')
    assert.equal(listing.status, 200)
    assert.notInclude(headerOf(listing.html), 'data-over-hero')
  })

  test('T-UI-063 signed in, the sign-out button over the hero is a ghost button, white on the photo', async ({
    assert,
  }) => {
    const user = await UserFactory.create()
    const { html } = await htmlPage(await signIn(user.id), '/')
    const button = /<button[^>]*>Sign out<\/button>/.exec(markup(html))?.[0] ?? ''
    // A fill of its own would hide the header's white text over the photos.
    assert.notMatch(button, /[ "]bg-background\b/)
    assert.include(button, 'over-hero:hover:text-white')
  })

  test('T-UI-063 while checkout is paused the banner is below the header, so it stays solid', async ({
    assert,
    cleanup,
  }) => {
    resetCheckoutStatusCache()
    cleanup(() => resetCheckoutStatusCache())
    await db.rawQuery(
      `INSERT INTO platform_settings (key, value) VALUES ('checkout_enabled', 'false'::jsonb)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`
    )
    const { html } = await htmlPage(testBrowser(), '/')
    assert.notInclude(/<header[^>]*>/.exec(markup(html))?.[0] ?? '', 'data-over-hero')
  })

  test('T-UI-063 every width of the hero photos is served as an image', async ({ assert }) => {
    const browser = testBrowser()
    for (const audience of ['men', 'women']) {
      for (const width of HERO_WIDTHS) {
        const response = await browser.request(`/images/hero/${audience}-${width}.webp`)
        assert.equal(response.status, 200, `${audience}-${width}`)
        assert.equal(response.headers.get('content-type'), 'image/webp')
      }
    }
  })
})

test.group('T-UI-051 the storefront home', () => {
  test('T-UI-051 a guest gets the home page, rendered on the server, with its ways in', async ({
    assert,
  }) => {
    const { status, html, page } = await htmlPage(testBrowser(), '/')
    assert.equal(status, 200)
    assert.equal(page?.component, 'storefront/home')
    assert.isFalse(page?.props.admin_link)
    const body = markup(html)
    // Server-rendered markup (ADR-0003), not an empty root; the heading is for screen readers.
    assert.match(
      body,
      /<h1 [^>]*class="[^"]*\bsr-only\b[^"]*"[^>]*>Fashion from shops across Nepal<\/h1>/
    )
    assert.include(body, `<link rel="canonical" href="${appUrl}/"`)
    assert.include(body, 'href="/login"')
    assert.notInclude(body, 'Sign out')
    assert.notInclude(body, 'href="/admin/logistics"')

    // The hero: two links, men then women, named by their call to action (the word is `aria-hidden`).
    const hero = between(body, '<section aria-label="Shop by audience"', '</section>')
    const links = [...hero.matchAll(/<a [^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g)]
    assert.deepEqual(
      links.map((link) => [link[1], spoken(link[2])]),
      [
        ['/men', 'Shop men'],
        ['/women', 'Shop women'],
      ]
    )
    // Each panel has its campaign photo, decoration only; the first is the page's LCP element.
    const photos = hero.match(/<img [^>]*>/g) ?? []
    assert.lengthOf(photos, 2)
    for (const [index, audience] of ['men', 'women'].entries()) {
      const photo = photos[index] ?? ''
      assert.include(photo, `src="/images/hero/${audience}-1200.webp"`)
      for (const width of HERO_WIDTHS)
        assert.include(photo, `/images/hero/${audience}-${width}.webp ${width}w`)
      assert.include(photo, 'alt=""')
    }
    assert.match(photos[0] ?? '', /fetchPriority="high"|fetchpriority="high"/)
    assert.notMatch(photos[1] ?? '', /fetchpriority="high"/i)

    // The facts under the hero: three, in order.
    const facts = between(body, '<ul', '</ul>', body.indexOf('</section>', body.indexOf(hero)))
    assert.lengthOf(facts.match(/<li[ >]/g) ?? [], 3)
    assert.deepEqual(
      paragraphs(facts).filter((_, index) => index % 2 === 0),
      ['Pay when it arrives', 'Delivered to your door', 'Track every order']
    )
    assert.include(facts, 'Cash on delivery. No card needed.')

    // How buying works: a numbered list of three steps.
    const how = between(body, '<section aria-labelledby="home-how"', '</section>')
    assert.include(how, 'How buying works</h2>')
    const steps = between(how, '<ol', '</ol>')
    assert.lengthOf(steps.match(/<li[ >]/g) ?? [], 3)
    assert.deepEqual(
      paragraphs(steps).filter((_, index) => index % 2 === 0),
      ['Order in a minute', 'We confirm by phone', 'Pay when it arrives']
    )

    // Every top-level category the storefront lists, as a link, and only those.
    const tiles = page?.props.categories as { slug: string }[]
    assert.deepEqual(
      tiles.map((tile) => tile.slug),
      ['clothing', 'traditional-wear', 'footwear', 'bags', 'watches', 'accessories']
    )
    const index = between(body, '<section aria-labelledby="home-categories"', '</section>')
    assert.deepEqual(
      [...index.matchAll(/<a [^>]*href="([^"]+)"/g)].map((link) => link[1]),
      tiles.map((tile) => `/c/${tile.slug}`)
    )
  })

  test('T-UI-051 the newest products, at most eight; no row without them', async ({ assert }) => {
    const empty = await htmlPage(testBrowser(), '/')
    assert.deepEqual(empty.page?.props.new_arrivals, [])
    assert.notInclude(markup(empty.html), 'New arrivals')
    const shop = await activeShop()
    for (let n = 1; n <= 9; n++) {
      await listed(shop, {
        title: `Arrival ${n}`,
        publishedAt: `2026-11-${String(n).padStart(2, '0')}T00:00:00Z`,
      })
    }
    // The hero shows campaign photos, not products, so a men's product is a new arrival too.
    await listed(shop, {
      title: 'Arrival 10',
      audience: [await valueId('audience', 'men')],
      publishedAt: '2026-11-10T00:00:00Z',
    })
    const { html, page } = await htmlPage(testBrowser(), '/')
    const cards = page?.props.new_arrivals as { title: string; href: string }[]
    assert.deepEqual(
      cards.map((card) => card.title),
      [
        'Arrival 10',
        'Arrival 9',
        'Arrival 8',
        'Arrival 7',
        'Arrival 6',
        'Arrival 5',
        'Arrival 4',
        'Arrival 3',
      ]
    )
    const body = markup(html)
    assert.include(body, 'New arrivals')
    assert.include(body, `href="${cards[0].href}"`)

    // With three columns the last two cards are hidden by the CSS, not left as a short
    // row (`homeCardPlacement`, T-UI-051 unit); the tests have no public media store, so
    // the photos themselves are not in this markup.
    assert.lengthOf(body.match(/sm:max-lg:hidden/g) ?? [], 2)
  })

  test('T-UI-051 a signed-in user gets the header with the sign-out button', async ({ assert }) => {
    const user = await UserFactory.create()
    const browser = await signIn(user.id)
    const { status, html, page } = await htmlPage(browser, '/')
    assert.equal(status, 200)
    assert.equal(page?.component, 'storefront/home')
    assert.include(markup(html), 'Sign out')
    assert.isFalse(page?.props.admin_link)
    assert.notInclude(html, 'href="/admin/logistics"')
  })

  test('T-UI-051 the admin link: {role} with MFA {mfa} sees it: {linked}')
    .with([
      { role: 'platform_admin', mfa: true, linked: true },
      { role: 'platform_admin', mfa: false, linked: false },
      { role: 'support_agent', mfa: true, linked: false },
    ])
    .run(async ({ assert }, { role, mfa, linked }) => {
      const staff = await staffUser(role)
      const browser = await signIn(staff, mfa ? new Date().toISOString() : undefined)
      const { status, html, page } = await htmlPage(browser, '/')
      assert.equal(status, 200)
      assert.equal(page?.props.admin_link, linked)
      assert.equal(html.includes('href="/admin/logistics"'), linked)
    })

  test('T-SEC-036 / sends the shared props and its own, nothing else, to a guest and to a signed-in user', async ({
    assert,
  }) => {
    const guest = testBrowser()
    await guest.open('/')
    const guestProps = await guest.props('/')
    assert.sameMembers(Object.keys(guestProps), [...SHARED_PROPS, ...HOME_PROPS])
    assert.isNull(guestProps.user)

    const user = await UserFactory.create()
    const member = await signIn(user.id)
    await member.open('/')
    const memberProps = await member.props('/')
    assert.sameMembers(Object.keys(memberProps), [...SHARED_PROPS, ...HOME_PROPS])
    // The home page shows no account, so it carries neither the name nor the email (docs/09 §4.2).
    // `email_verified` is for the line about guest chats that wait for a confirmed email (chat part C3).
    assert.deepEqual(memberProps.user, {
      id: user.id,
      email: null,
      email_verified: true,
    })
  })
})
