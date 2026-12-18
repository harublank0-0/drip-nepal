import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { test } from '@japa/runner'
import { chatEntryVisible, type ChatPlace } from '#shared/ui/chat_entry'

/*
 * T-UI-072 (docs/08 §3.1 "Chat", §4.3 `ChatLauncher`, §11.3, §11.4; docs/09 §13.12 rule 11; 02
 * J-21; chat part C2): where chat's entry points show. `chatEntryVisible` is true only while
 * `chat_enabled` is on and the shop is `active`, at each place but the review step, where it is
 * never true. The buy bar's one row at 320, 360 and 390 px with 44 px targets is checked in a
 * browser, not here. The second half reads the sources, as T-UI-059 does, so the places the
 * rule guards stay wired to it: each page asks for its own place, and the pages that must not
 * carry a Chat button (the review step, the tracking and order-complete pages, the shop links
 * themselves, the sticky action bar) hold no chat code at all. Comments are removed before a
 * source is read.
 */

// Every place and what the rule must say for it while chat is on and the shop is active.
const VISIBLE: Record<ChatPlace, boolean> = {
  product: true,
  buy_bar: true,
  order: true,
  cart: true,
  checkout_delivery: true,
  checkout_review: false,
}
const PLACES = Object.keys(VISIBLE) as ChatPlace[]
const NOT_ACTIVE = ['pending_review', 'rejected', 'suspended', 'closed', 'ACTIVE', ' active', '']

test.group('T-UI-072 chatEntryVisible', () => {
  test('T-UI-072 chat on and an active shop show every entry point but the review step', ({
    assert,
  }) => {
    for (const place of PLACES) {
      assert.equal(
        chatEntryVisible({ enabled: true, shopStatus: 'active', place }),
        VISIBLE[place],
        place
      )
    }
  })

  test('T-UI-072 the review step shows none, whatever the switch and the shop', ({ assert }) => {
    for (const enabled of [true, false]) {
      for (const shopStatus of ['active', ...NOT_ACTIVE, null]) {
        assert.isFalse(
          chatEntryVisible({ enabled, shopStatus, place: 'checkout_review' }),
          `${enabled} ${shopStatus}`
        )
      }
    }
  })

  test('T-UI-072 chat off shows none, at any place, for an active shop', ({ assert }) => {
    for (const place of PLACES) {
      assert.isFalse(chatEntryVisible({ enabled: false, shopStatus: 'active', place }), place)
    }
  })

  test('T-UI-072 a shop that is not active shows none, at any place, with chat on', ({
    assert,
  }) => {
    for (const place of PLACES) {
      for (const shopStatus of [...NOT_ACTIVE, null]) {
        assert.isFalse(
          chatEntryVisible({ enabled: true, shopStatus, place }),
          `${place} ${shopStatus}`
        )
      }
    }
  })

  test('T-UI-072 a switch that is not exactly true shows none', ({ assert }) => {
    // The shared prop is a boolean, but a page whose props lack it must fail closed.
    for (const place of PLACES) {
      assert.isFalse(
        chatEntryVisible({ enabled: undefined as unknown as boolean, shopStatus: 'active', place })
      )
    }
  })
})

const root = fileURLToPath(new URL('../../../inertia/', import.meta.url))

const read = (path: string) =>
  readFileSync(root + path, 'utf8')
    .replaceAll(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replaceAll(/(?<=^|[\s{(])\/\*[\s\S]*?\*\//gm, '')
    .replaceAll(/^\s*\/\/.*$/gm, '')

// The places a source asks the rule about: `place: 'cart'` and the like.
const placesAsked = (source: string) =>
  [...source.matchAll(/place:\s*'([a-z_]+)'/g)].map((match) => match[1]).sort()

test.group('T-UI-072 the places that ask the rule', () => {
  test('T-UI-072 each page asks for its own place, and the product page says its shop is active', ({
    assert,
  }) => {
    const product = read('pages/storefront/product.tsx')
    assert.deepEqual(placesAsked(product), ['buy_bar', 'product'])
    // A product on sale has an active shop by construction, so the page says so to the rule.
    assert.lengthOf(product.match(/shopStatus:\s*'active'/g) ?? [], 2)

    const order = read('components/account/customer_order_view.tsx')
    assert.deepEqual(placesAsked(order), ['order'])
    assert.include(order, 'shopStatuses[')

    const cart = read('components/cart/cart_screen.tsx')
    assert.deepEqual(placesAsked(cart), ['cart'])
    assert.include(cart, 'group.shop.status')

    // The checkout asks for the delivery step's place and, on the other step, the review's,
    // so the rule, not the screen, is what keeps the last step free of the link.
    const checkout = read('components/checkout/checkout_screen.tsx')
    assert.deepEqual(placesAsked(checkout), [])
    assert.match(checkout, /'checkout_delivery'/)
    assert.match(checkout, /'checkout_review'/)
    assert.include(checkout, 'group.shop.status')
  })

  test('T-UI-072 every page reads the switch from the shared chat prop and not from the checkout switch', ({
    assert,
  }) => {
    assert.include(read('pages/storefront/product.tsx'), 'enabled: chat.enabled')
    assert.include(read('pages/storefront/cart.tsx'), 'chatEnabled={chat.enabled}')
    assert.include(read('pages/storefront/checkout.tsx'), 'chatEnabled={chat.enabled}')
    assert.include(read('pages/account/order.tsx'), 'chatEnabled={chat.enabled}')
  })

  test('T-UI-072 the review step, the order-complete and tracking pages, the shop links and the action bar hold no chat code', ({
    assert,
  }) => {
    for (const path of [
      'components/checkout/review_step.tsx',
      'components/checkout/delivery_step.tsx',
      'components/checkout/order_parts.tsx',
      'components/checkout/order_confirmation.tsx',
      'components/common/action_bar.tsx',
      'pages/storefront/checkout_complete.tsx',
      'pages/storefront/track.tsx',
      'pages/storefront/track_order.tsx',
    ]) {
      assert.notMatch(read(path), /chat/i, path)
    }
    // The shop links take the Chat button from their caller: they import no chat module, so the
    // tracking and order-complete pages, which use them, carry none.
    const links = read('components/common/shop_links.tsx')
    assert.notMatch(links, /chat_launcher|ChatLauncher|chatEntryVisible/)
  })

  test('T-UI-072 the cart link is a link under the checkout button, and the delivery link is under the summary, never in a bar', ({
    assert,
  }) => {
    const cart = read('components/cart/cart_screen.tsx')
    assert.match(cart, /entryPoint:\s*'cart'/)
    assert.match(cart, /variant="link"/)
    const summary = read('components/checkout/order_summary.tsx')
    assert.match(summary, /entryPoint:\s*'checkout'/)
    assert.match(summary, /variant="link"/)
    // The sticky bar of the phone carries the icon on the product page only.
    assert.match(read('components/catalog/sticky_buy_bar.tsx'), /variant="icon"/)
    for (const path of [
      'components/cart/cart_screen.tsx',
      'components/checkout/order_summary.tsx',
    ]) {
      assert.notMatch(read(path), /variant="icon"|variant="button"/, path)
    }
  })
})
