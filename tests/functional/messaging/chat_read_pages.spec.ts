import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { productPath } from '#modules/catalog/domain/identifiers'
import { staysOnPage } from '#shared/ui/chat_reads'
import { testBrowser } from '#tests/support/browser'
import { forgetMade, placedAccountOrder, placedGuestOrder, visitor } from '#tests/support/checkout'
import type { Guest } from '#tests/support/identity'
import { useJobBoss } from '#tests/support/jobs'

/*
 * T-UI-072 (docs/08 §2.2 "Chat on these pages"; docs/09 §13.12 rule 12; chat part C3): what the
 * address of each page that has a chat launcher answers to the read of the shared `chat` prop after
 * a window, an Inertia partial reload of that address (`only: chat`, `X-Poll: 1`; `readChat`). The
 * client drops an error answer, and an answer of another path (`staysOnPage`), so a page is never
 * replaced by what the read brings; these tests are the facts about the server that make that rule
 * needed, and what each page says. That a dropped answer leaves the page as it was, a half-filled
 * delivery form included, is a browser check.
 *
 * - A guest's pages (the product page, the cart, the delivery step, the tracking page) answer 200
 *   as themselves, whatever has changed since they were drawn, with `chat` and none of their own
 *   props: the checkout answers a partial reload where a full visit with nothing to check out is
 *   sent to the cart.
 * - A signed-in customer's pages answer as themselves while the session stands, and every one of the
 *   five, the account's order page too, redirects to the sign-in page when the session has ended
 *   (07 §3.3): an answer whose path is not the page's.
 * - A product whose address has an old slug is a 301 to the new one, and a tracking page that this
 *   browser may not read is the 404 page, which `onHttpException` drops.
 */

const PRODUCT = 'storefront/product'
const CART = 'storefront/cart'
const CHECKOUT = 'storefront/checkout'
const TRACK = 'storefront/track_order'
const ORDER = 'account/order'

type Answer = {
  status: number
  location: string | null
  page: { component: string; url: string; props: Record<string, unknown> } | null
}

// The Inertia version of the build, which a partial reload must send.
async function buildVersion() {
  const response = await testBrowser().request('/login', { headers: { Accept: 'text/html' } })
  return /"version":"([^"]*)"/.exec(await response.text())?.[1] ?? ''
}

// The read a page makes after a window, as the browser sends it, and what it is answered; no redirect is followed.
async function chatRead(client: Guest, path: string, component: string): Promise<Answer> {
  const response = await client.browser.request(path, {
    headers: {
      'X-Inertia': 'true',
      'X-Inertia-Version': await buildVersion(),
      'X-Inertia-Partial-Component': component,
      'X-Inertia-Partial-Data': 'chat',
      'X-Poll': '1',
      'X-Forwarded-For': client.ip,
    },
  })
  const text = await response.text()
  return {
    status: response.status,
    location: response.headers.get('location'),
    page: response.status === 200 ? JSON.parse(text) : null,
  }
}

// A client with the same session, so that one read of a stale session does not end it for the next.
const sameSession = (client: Guest): Guest => ({ browser: client.browser.clone(), ip: client.ip })

// The five addresses that carry a launcher, for the order `placed` made with its tee.
async function pagesOf(placed: { number: string; made: { productId: string; publicId: string } }) {
  const product = await db.from('products').where('id', placed.made.productId).firstOrFail()
  return [
    {
      name: 'product page',
      path: productPath(product.slug, placed.made.publicId),
      component: PRODUCT,
    },
    { name: 'cart', path: '/cart', component: CART },
    { name: 'delivery step', path: '/checkout', component: CHECKOUT },
    { name: 'tracking page', path: `/track/${placed.number}`, component: TRACK },
    { name: 'account order page', path: `/account/orders/${placed.number}`, component: ORDER },
  ]
}

// What a page holds of its own, which a read of `chat` alone must not bring.
const OWN_PROPS = ['product', 'cart', 'order', 'addresses']

test.group('T-UI-072 what each page with a launcher answers to the read of chat', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.teardown(forgetMade)

  test('T-UI-072 a guest’s four pages answer the read as themselves, with chat and none of their own props, also the delivery step with nothing left to check out', async ({
    assert,
  }) => {
    const placed = await placedGuestOrder()
    const all = await pagesOf(placed)
    // The account's order page is behind `auth`: a guest has none.
    const pages = all.filter((page) => page.component !== ORDER)
    for (const page of pages) {
      const answer = await chatRead(placed.client, page.path, page.component)
      assert.equal(answer.status, 200, page.name)
      assert.equal(answer.page?.component, page.component, page.name)
      assert.isTrue(staysOnPage(page.path, answer.page!.url), page.name)
      assert.property(answer.page!.props, 'chat', page.name)
      for (const own of OWN_PROPS)
        assert.notProperty(answer.page!.props, own, `${page.name} ${own}`)
    }
  })

  test('T-UI-072 a signed-in customer’s five pages answer the read as themselves while the session stands, and every one redirects to the sign-in page once it has ended: an answer of another path', async ({
    assert,
  }) => {
    const placed = await placedAccountOrder()
    const pages = await pagesOf(placed)
    // Each page reads with the cookies as they were, whatever an earlier answer has set.
    const standing = new Map<string, Guest>(
      pages.map((page) => [page.name, sameSession(placed.client)])
    )
    const ended = new Map<string, Guest>(
      pages.map((page) => [page.name, sameSession(placed.client)])
    )

    for (const page of pages) {
      const answer = await chatRead(standing.get(page.name)!, page.path, page.component)
      assert.equal(answer.status, 200, page.name)
      assert.equal(answer.page?.component, page.component, page.name)
      assert.isTrue(staysOnPage(page.path, answer.page!.url), page.name)
      assert.property(answer.page!.props, 'chat', page.name)
    }

    // "Sign out everywhere", or a password change, from another tab. The first stale read ends the
    // session on the server, and a page a guest may open would then answer as a guest, so the session
    // is put back before each read.
    const kept = await db.from('sessions').where('user_id', placed.user.id)
    assert.lengthOf(kept, 1)
    await db.from('users').where('id', placed.user.id).update({ security_stamp: randomUUID() })
    for (const page of pages) {
      await db.from('sessions').where('id', kept[0].id).delete()
      await db.table('sessions').insert(kept[0])
      const answer = await chatRead(ended.get(page.name)!, page.path, page.component)
      assert.equal(answer.status, 302, page.name)
      assert.match(answer.location ?? '', /\/login(\?|$)/, page.name)
      assert.isFalse(staysOnPage(page.path, answer.location ?? ''), page.name)
    }
  })

  test('T-UI-072 a product at an old address is a 301 to its own, and a tracking page this browser may not read is the 404 page: answers the client does not set', async ({
    assert,
  }) => {
    const placed = await placedGuestOrder()
    const [product] = await pagesOf(placed)
    const current = product.path
    const old = current.replace(/^\/p\/.+-([a-z0-9]+)$/, '/p/an-old-slug-$1')
    assert.notEqual(old, current)
    const moved = await chatRead(placed.client, old, PRODUCT)
    assert.equal(moved.status, 301)
    assert.equal(moved.location, current)
    assert.isFalse(staysOnPage(old, moved.location ?? ''))

    const stranger = await visitor()
    const missing = await chatRead(stranger, `/track/${placed.number}`, TRACK)
    assert.equal(missing.status, 404)
  })
})
