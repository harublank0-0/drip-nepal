import { test } from '@japa/runner'
import { testBrowser } from '#tests/support/browser'

/*
 * T-UI-055: the storefront's notice bar and footer (docs/08 §2.7; redesign 2).
 * On every storefront page the server HTML opens with the black notice bar
 * (cash on delivery, "Track an order") before the header, and ends with the
 * storefront footer: the sentence about the marketplace, then the audience
 * pages, help ("Track an order"; the support contact when one is configured,
 * which the test environment has not) and the legal documents, in that order,
 * and the wordmark, hidden from screen readers. The account pages use the same
 * footer but render in the browser, so their server HTML cannot show it. The
 * sign-in pages keep the compact footer, whose links open in a new tab, and no
 * notice bar.
 */
async function html(path: string) {
  const response = await testBrowser().request(path, { headers: { Accept: 'text/html' } })
  return { status: response.status, body: await response.text() }
}

const markup = (body: string) =>
  body.replaceAll(/<script[\s\S]*?<\/script>/g, '').replaceAll(/data-page="[^"]*"/g, '')

const PAGES = ['/', '/men', '/c/t-shirts', '/search', '/track']

test.group('T-UI-055 the storefront notice bar and footer', () => {
  test('T-UI-055 the notice bar comes before the header on every storefront page', async ({
    assert,
  }) => {
    for (const path of PAGES) {
      const page = await html(path)
      assert.equal(page.status, 200, path)
      const body = markup(page.body)
      const notice = body.indexOf('Cash on delivery. No card needed.')
      const header = body.indexOf('<header')
      assert.isAbove(notice, -1, path)
      assert.isBelow(notice, header, path)
      assert.include(body.slice(notice, header), 'href="/track"', path)
      assert.include(body.slice(0, header), '<aside aria-label="About buying here"', path)
    }
  })

  test('T-UI-055 the footer holds the audience pages, help and the legal documents, in order', async ({
    assert,
  }) => {
    for (const path of PAGES) {
      const page = await html(path)
      const body = markup(page.body)
      const footer = body.slice(body.indexOf('<footer'), body.indexOf('</footer>'))
      assert.include(footer, '<nav aria-label="Footer"', path)
      const order = [
        footer.indexOf('Fashion from Nepali shops, paid in cash when it arrives.'),
        footer.indexOf('href="/men"'),
        footer.indexOf('href="/women"'),
        footer.indexOf('href="/track"'),
        footer.indexOf('href="/legal/terms"'),
        footer.indexOf('href="/legal/privacy"'),
      ]
      assert.notInclude(order, -1, `${path}: ${order}`)
      assert.deepEqual(
        order,
        [...order].sort((a, b) => a - b),
        `${path}: ${order}`
      )
      assert.include(footer, '© DripNepal', path)
      // The wordmark at the bottom is decoration: hidden, with no text of its own for a reader.
      const giant = footer.match(/<span[^>]*text-giant[^>]*>/)?.[0] ?? ''
      assert.include(giant, 'aria-hidden="true"', path)
    }
  })

  test('T-UI-055 the sign-in pages keep the compact footer and have no notice bar', async ({
    assert,
  }) => {
    const login = await html('/login')
    const body = markup(login.body)
    assert.notInclude(body, 'Cash on delivery. No card needed.')
    const footer = body.slice(body.indexOf('<footer'), body.indexOf('</footer>'))
    assert.notInclude(footer, 'Fashion from Nepali shops')
    assert.include(footer, 'target="_blank"')
  })
})
