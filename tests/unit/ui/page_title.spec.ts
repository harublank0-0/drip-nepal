import { test } from '@japa/runner'
import { pageTitle, shopUnreadOf } from '#shared/ui/page_title'

/*
 * T-UI-071 (docs/08 §2.5 "Messages in the seller area", §2.7; chat part C2): the document title of
 * every page is `{title} - {app name}` as it always was, with "(n) " in front while n conversations
 * of the shop are unread, and nothing at 0 or for no count. `inertia/app.tsx` and `inertia/ssr.tsx`
 * build every title with these two functions, so a page's own title never changes.
 */
test.group('T-UI-071 the title with the unread count', () => {
  test('T-UI-071 "(n) " comes before the page title while n are unread', ({ assert }) => {
    assert.equal(
      pageTitle('Orders · Demo Pasal', 'DripNepal', 2),
      '(2) Orders · Demo Pasal - DripNepal'
    )
    assert.equal(
      pageTitle('Messages · Demo Pasal', 'DripNepal', 120),
      '(120) Messages · Demo Pasal - DripNepal'
    )
  })

  test('T-UI-071 nothing is added at 0 or for no count, so every other title is as it was', ({
    assert,
  }) => {
    assert.equal(
      pageTitle('Orders · Demo Pasal', 'DripNepal', 0),
      'Orders · Demo Pasal - DripNepal'
    )
    assert.equal(
      pageTitle('Orders · Demo Pasal', 'DripNepal', null),
      'Orders · Demo Pasal - DripNepal'
    )
    assert.equal(
      pageTitle('Black Hoodie · Demo Pasal', 'DripNepal', null),
      'Black Hoodie · Demo Pasal - DripNepal'
    )
  })

  test('T-UI-071 a page with no title of its own is the app name, with the count when there is one', ({
    assert,
  }) => {
    assert.equal(pageTitle('', 'DripNepal', null), 'DripNepal')
    assert.equal(pageTitle('', 'DripNepal', 3), '(3) DripNepal')
  })
})

test.group('T-UI-071 the count a page carries', () => {
  test('T-UI-071 chat.shop_unread of the page props, when it is a count', ({ assert }) => {
    assert.equal(shopUnreadOf({ chat: { shop_unread: 2 } }), 2)
    assert.equal(shopUnreadOf({ chat: { shop_unread: 0 } }), 0)
  })

  test('T-UI-071 anything else is no count', ({ assert }) => {
    for (const props of [
      undefined,
      null,
      'chat',
      {},
      { chat: null },
      { chat: 'x' },
      { chat: {} },
      { chat: { shop_unread: null } },
      { chat: { shop_unread: '2' } },
      { chat: { shop_unread: -1 } },
      { chat: { shop_unread: 1.5 } },
      { chat: { unread: 4 } },
    ]) {
      assert.isNull(shopUnreadOf(props), JSON.stringify(props))
    }
  })
})
