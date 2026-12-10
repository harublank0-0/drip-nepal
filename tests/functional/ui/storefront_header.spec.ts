import { test } from '@japa/runner'
import { NAVIGATION } from '#shared/catalog/navigation'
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
    const menus = header.match(/<details\b[\s\S]*?<\/details>/g) ?? []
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
  })
})
