import { test } from '@japa/runner'
import { NAVIGATION } from '#shared/catalog/navigation'
import env from '#start/env'
import { testBrowser } from '#tests/support/browser'

/*
 * T-UI-050: the storefront header (docs/08 §2.7; R1-S part 3d-iii-b;
 * redesign 2). On every storefront page the server HTML holds, in the order
 * the header shows them, the main navigation with the audience pages as links,
 * the brand, the search button, the account part ("Sign in" for a guest) and
 * the cart. Each audience page has a `<details>` disclosure with a labelled
 * summary, and its entries are in the server HTML inside it, once: the phone
 * menu and the search are native dialogs that are closed and render their
 * content only when opened. The sign-in pages keep their own header.
 */
async function html(path: string) {
  const response = await testBrowser().request(path, { headers: { Accept: 'text/html' } })
  return { status: response.status, body: await response.text() }
}

const markup = (body: string) =>
  body.replaceAll(/<script[\s\S]*?<\/script>/g, '').replaceAll(/data-page="[^"]*"/g, '')

const headerOf = (body: string) => body.slice(body.indexOf('<header'), body.indexOf('</header>'))

test.group('T-UI-050 the storefront header', () => {
  test('T-UI-050 the header leads every storefront page, in order', async ({ assert }) => {
    for (const path of ['/', '/men', '/c/t-shirts', '/search']) {
      const page = await html(path)
      assert.equal(page.status, 200, path)
      const body = markup(page.body)
      const header = headerOf(body)
      const nav = header.indexOf('aria-label="Main"')
      const brand = header.indexOf('DripNepal')
      const search = header.indexOf('>Search</span>')
      const signIn = header.indexOf('>Sign in</a>')
      const cart = header.indexOf('href="/cart"')
      assert.isAbove(nav, -1, path)
      assert.isTrue(
        nav < brand && brand < search && search < signIn && signIn < cart,
        `${path}: ${[nav, brand, search, signIn, cart]}`
      )
      for (const audience of ['/men', '/women']) {
        assert.include(header, `href="${audience}"`, path)
      }
      assert.include(header, 'Men categories')
      assert.include(header, 'Women categories')
      assert.include(header, 'href="/login"')
    }
  })

  test('T-UI-050 each audience lists its entries once, in a details disclosure', async ({
    assert,
  }) => {
    const page = await html('/')
    const header = headerOf(markup(page.body))
    // The category menus by their name: the theme menu is a disclosure too.
    const menus = header.match(/<details\b[^>]*name="header-categories"[\s\S]*?<\/details>/g) ?? []
    assert.lengthOf(menus, 2)
    for (const [index, [audience, label]] of [
      ['men', 'Men'],
      ['women', 'Women'],
    ].entries()) {
      const entries = NAVIGATION.filter(
        (entry) => entry.audience === audience && entry.categorySlug !== null
      )
      assert.isAbove(entries.length, 0, audience)
      assert.include(menus[index], `${label} categories`)
      assert.match(menus[index], /<summary\b/)
      for (const entry of entries) {
        assert.include(menus[index], `href="${entry.path}"`, entry.path)
        // The phone menu renders its links only while open: no second copy.
        assert.lengthOf(header.split(`href="${entry.path}"`), 2, entry.path)
      }
    }
  })

  test('T-UI-050 the menu and the search are closed native dialogs', async ({ assert }) => {
    for (const path of ['/', '/men', '/search']) {
      const page = await html(path)
      const header = headerOf(markup(page.body))
      assert.lengthOf(header.match(/<dialog\b/g) ?? [], 2, path)
      // An `open` attribute, not the `open:` variants in a class list.
      assert.notMatch(header, /<dialog\b[^>]*\sopen(?:=|\s|>)/, path)
    }
  })

  test('T-UI-050 the current audience page is marked in the header', async ({ assert }) => {
    const page = await html('/men')
    const header = headerOf(markup(page.body))
    assert.match(
      header,
      /<a[^>]*href="\/men"[^>]*aria-current="page"|<a[^>]*aria-current="page"[^>]*href="\/men"/
    )
    assert.notMatch(header, /<a[^>]*href="\/women"[^>]*aria-current="page"/)
  })

  test('T-UI-050 the sign-in pages keep their own header', async ({ assert }) => {
    const login = await html('/login')
    const page = markup(login.body)
    assert.notInclude(page, 'aria-label="Main"')
    // The compact header still ends with the theme menu (08 §1.2).
    assert.include(headerOf(page), '>Theme: Light</span>')
  })

  test('T-UI-050 the theme menu marks the stored choice, between search and sign in ({cookie})')
    .with([
      { cookie: '(none)', send: undefined, label: 'Light', checked: 'light' },
      { cookie: 'light', send: 'light', label: 'Light', checked: 'light' },
      { cookie: 'dark', send: 'dark', label: 'Dark', checked: 'dark' },
      { cookie: 'system', send: 'system', label: 'System', checked: 'system' },
    ])
    .run(async ({ assert }, { send, label, checked }) => {
      // `fetch`, not the test browser: the request carries only the theme cookie.
      const response = await fetch(`http://${env.get('HOST')}:${env.get('PORT')}/men`, {
        headers: send === undefined ? {} : { Cookie: `dn_theme=${send}` },
      })
      const header = headerOf(markup(await response.text()))
      const menu =
        header.match(/<details\b(?![^>]*header-categories)[\s\S]*?<\/details>/)?.[0] ?? ''
      assert.include(menu, `>Theme: ${label}</span>`)
      const radios = [...menu.matchAll(/<input type="radio"[^>]*>/g)].map((match) => match[0])
      const valueOf = (radio: string) => radio.match(/value="(\w+)"/)?.[1]
      assert.deepEqual(radios.map(valueOf), ['light', 'dark', 'system'])
      assert.deepEqual(radios.filter((radio) => /\schecked(=|\s|\/|>)/.test(radio)).map(valueOf), [
        checked,
      ])
      const search = header.indexOf('>Search</span>')
      const theme = header.indexOf('>Theme: ')
      const signIn = header.indexOf('>Sign in</a>')
      assert.isTrue(search < theme && theme < signIn, `${[search, theme, signIn]}`)
    })
})
