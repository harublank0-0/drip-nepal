import { readFileSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from '@japa/runner'
import { chatEntryVisible, type ChatPlace } from '#shared/ui/chat_entry'

/*
 * T-UI-072 (docs/08 §3.1 "Chat", §4.3 `ChatLauncher`, §11.3, §11.4; docs/09 §13.12 rule 11; 02
 * J-21; chat part C2): where chat's entry points show. `chatEntryVisible` is true only while
 * `chat_enabled` is on and the shop takes chats (`shopActive`, a boolean the server's
 * transformers work out: a customer may not learn a shop's status, docs/07 §4.4), at each place
 * but the review step, where it is never true. The buy bar's one row at 320, 360 and 390 px with
 * 44 px targets is checked in a browser, not here. The second half reads the sources, as T-UI-059
 * does, so the places the rule guards stay wired to it: each page asks for its own place, no
 * status string reaches a page, a component or the rule, and the pages that must not carry a
 * Chat button (the review step, the order-complete page, the shop links themselves, the sticky
 * action bar) hold no chat code at all; the tracking page holds the launcher only. Comments are
 * removed before a source is read.
 */

// Every place and what the rule must say for it while chat is on and the shop takes chats.
const VISIBLE: Record<ChatPlace, boolean> = {
  product: true,
  buy_bar: true,
  order: true,
  track: true,
  cart: true,
  checkout_delivery: true,
  checkout_review: false,
}
const PLACES = Object.keys(VISIBLE) as ChatPlace[]
// What a page whose props lack the boolean, or hold anything but `true`, hands the rule.
const NOT_TRUE = [false, undefined, null, 'true', 'active', 1] as unknown as boolean[]

test.group('T-UI-072 chatEntryVisible', () => {
  test('T-UI-072 chat on and a shop that takes chats show every entry point but the review step', ({
    assert,
  }) => {
    for (const place of PLACES) {
      assert.equal(
        chatEntryVisible({ enabled: true, shopActive: true, place }),
        VISIBLE[place],
        place
      )
    }
  })

  test('T-UI-072 the review step shows none, whatever the switch and the shop', ({ assert }) => {
    for (const enabled of [true, false]) {
      for (const shopActive of [true, ...NOT_TRUE]) {
        assert.isFalse(
          chatEntryVisible({ enabled, shopActive, place: 'checkout_review' }),
          `${enabled} ${shopActive}`
        )
      }
    }
  })

  test('T-UI-072 chat off shows none, at any place, for a shop that takes chats', ({ assert }) => {
    for (const place of PLACES) {
      assert.isFalse(chatEntryVisible({ enabled: false, shopActive: true, place }), place)
    }
  })

  test('T-UI-072 a shop that does not take chats shows none, at any place, with chat on', ({
    assert,
  }) => {
    for (const place of PLACES) {
      for (const shopActive of NOT_TRUE) {
        assert.isFalse(
          chatEntryVisible({ enabled: true, shopActive, place }),
          `${place} ${shopActive}`
        )
      }
    }
  })

  test('T-UI-072 a switch that is not exactly true shows none', ({ assert }) => {
    // The shared prop is a boolean, but a page whose props lack it must fail closed.
    for (const place of PLACES) {
      for (const enabled of NOT_TRUE) {
        assert.isFalse(
          chatEntryVisible({ enabled, shopActive: true, place }),
          `${place} ${enabled}`
        )
      }
    }
  })
})

const root = fileURLToPath(new URL('../../../inertia/', import.meta.url))
const shared = fileURLToPath(new URL('../../../shared/', import.meta.url))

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
    assert.lengthOf(product.match(/shopActive:\s*true/g) ?? [], 2)

    const order = read('components/account/customer_order_view.tsx')
    assert.deepEqual(placesAsked(order), ['order'])
    assert.include(order, 'shopsActive[')

    // The tracking page asks for its own place, by the shop's slug, for a guest as for the account.
    const track = read('components/track/order_tracking_view.tsx')
    assert.deepEqual(placesAsked(track), ['track'])
    assert.include(track, 'shopsActive[shopOrder.shop_slug]')
    assert.include(track, "entryPoint: 'order'")

    const cart = read('components/cart/cart_screen.tsx')
    assert.deepEqual(placesAsked(cart), ['cart'])
    assert.include(cart, 'group.shop.active')

    // The checkout asks for the delivery step's place and, on the other step, the review's,
    // so the rule, not the screen, is what keeps the last step free of the link.
    const checkout = read('components/checkout/checkout_screen.tsx')
    assert.deepEqual(placesAsked(checkout), [])
    assert.match(checkout, /'checkout_delivery'/)
    assert.match(checkout, /'checkout_review'/)
    assert.include(checkout, 'group.shop.active')
  })

  test('T-UI-072 no shop status reaches a page, a component or the rule: they hold one boolean', ({
    assert,
  }) => {
    for (const path of [
      'pages/storefront/product.tsx',
      'pages/storefront/cart.tsx',
      'pages/storefront/checkout.tsx',
      'pages/account/order.tsx',
      'pages/storefront/track_order.tsx',
      'components/account/customer_order_view.tsx',
      'components/track/order_tracking_view.tsx',
      'components/cart/cart_screen.tsx',
      'components/checkout/checkout_screen.tsx',
      'components/checkout/order_summary.tsx',
      'components/catalog/sticky_buy_bar.tsx',
      'components/common/shop_links.tsx',
    ]) {
      assert.notMatch(
        read(path),
        /shopStatus|shop_status|shopStatuses|group\.shop\.status|suspended|pending_review/,
        path
      )
    }
    for (const path of ['ui/chat_entry.ts', 'ui/cart_notices.ts']) {
      const source = readFileSync(shared + path, 'utf8')
        .replaceAll(/\/\*[\s\S]*?\*\//g, '')
        .replaceAll(/^\s*\/\/.*$/gm, '')
      assert.notMatch(source, /shopStatus|\bstatus\?: string|'active'/, path)
    }
  })

  test('T-UI-072 every page reads the switch from the shared chat prop and not from the checkout switch', ({
    assert,
  }) => {
    assert.include(read('pages/storefront/product.tsx'), 'enabled: chat.enabled')
    assert.include(read('pages/storefront/cart.tsx'), 'chatEnabled={chat.enabled}')
    assert.include(read('pages/storefront/checkout.tsx'), 'chatEnabled={chat.enabled}')
    assert.include(read('pages/account/order.tsx'), 'chatEnabled={chat.enabled}')
    assert.include(read('pages/storefront/track_order.tsx'), 'chatEnabled={chat.enabled}')
  })

  test('T-UI-072 the review step, the order-complete page, the lookup form, the shop links and the action bar hold no chat code, and the tracking page holds the launcher and no other chat module', ({
    assert,
  }) => {
    for (const path of [
      'components/checkout/review_step.tsx',
      'components/checkout/delivery_step.tsx',
      'components/checkout/order_confirmation.tsx',
      'components/common/action_bar.tsx',
      'pages/storefront/checkout_complete.tsx',
      'pages/storefront/track.tsx',
    ]) {
      assert.notMatch(read(path), /chat/i, path)
    }
    // The shop links and the package block take the Chat button from their caller: they import no
    // chat module, so the order-complete page, which uses both, carries none.
    const CHAT_CODE = /chat_launcher|ChatLauncher|chatEntryVisible|components\/chat\//
    assert.notMatch(read('components/common/shop_links.tsx'), CHAT_CODE)
    assert.notMatch(read('components/checkout/order_parts.tsx'), CHAT_CODE)
    // The tracking page's own files: the launcher and the rule, and nothing else of chat (the window
    // is the launcher's chunk), the page reading the switch from the shared prop alone.
    const view = read('components/track/order_tracking_view.tsx')
    assert.deepEqual(
      [...view.matchAll(/from '~\/components\/chat\/([a-z_]+)'/g)].map((match) => match[1]),
      ['chat_launcher']
    )
    assert.notMatch(read('pages/storefront/track_order.tsx'), /components\/chat\/|ChatLauncher/)
    // The button is built in the tracking view and handed to the package block as its first link.
    assert.match(view, /firstLink=\{\s*chatEntryVisible\(/)
    assert.include(read('components/checkout/order_parts.tsx'), 'chat={firstLink}')
  })

  test('T-UI-072 the cart link is a link under the checkout button, and the delivery link is under the summary, never in a bar', ({
    assert,
  }) => {
    const cart = read('components/cart/cart_screen.tsx')
    assert.match(cart, /entryPoint:\s*'cart'/)
    assert.match(cart, /variant="text"/)
    const summary = read('components/checkout/order_summary.tsx')
    assert.match(summary, /entryPoint:\s*'checkout'/)
    assert.match(summary, /variant="text"/)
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

test.group('T-UI-072 the wiring of the chat window, its launcher and the live hooks', () => {
  test('T-UI-072 the window and the seller layout read by timer while their channel is not live, and the window follows none once signed out', ({
    assert,
  }) => {
    const customer = read('hooks/use_chat_conversation.ts')
    const seller = read('hooks/use_shop_inbox.ts')
    for (const hook of [customer, seller]) {
      assert.include(hook, 'readsByTimer({')
      assert.include(hook, 'window.setInterval(')
      assert.include(hook, 'CATCH_UP_EVERY_MS)')
      assert.include(hook, 'window.clearInterval(timer)')
    }
    // The window reads through the reads a signal makes, so they never overlap; the layout through its queue.
    assert.match(
      customer,
      /void refreshNewest\(\)\s*void refreshListing\(\)\s*\}, CATCH_UP_EVERY_MS\)/
    )
    assert.include(seller, 'window.setInterval(() => queue.current?.ask(), CATCH_UP_EVERY_MS)')
    assert.include(customer, "following: phase !== 'signed_out' && conversationId !== null")
    assert.include(seller, 'following: channel !== null')
    assert.match(customer, /conversationId === null \|\| phase === 'signed_out'\s*\? null/)
  })

  test('T-UI-072 every variant shows a busy state while its window loads', ({ assert }) => {
    const launcher = read('components/chat/chat_launcher.tsx')
    // One class string for the state `aria-busy` marks, on each of the four variants.
    assert.match(launcher, /const BUSY = '[^']*aria-busy:opacity-60[^']*'/)
    assert.equal(launcher.match(/^\s+BUSY,$/gm)?.length, 4)
    assert.equal(launcher.match(/aria-busy=\{loading \|\| undefined\}/g)?.length, 4)
  })

  test('T-UI-072 a launcher that unmounts with its window open tells the page it closed, without setting state', ({
    assert,
  }) => {
    const launcher = read('components/chat/chat_launcher.tsx')
    assert.match(
      launcher,
      /const held = hold\.current\s*if \(held === null\) return\s*hold\.current = null\s*held\.abandon\(\)\s*const tell = notify\.current\s*window\.setTimeout\(\(\) => tell\?\.\(false\), 0\)/
    )
  })

  test('T-UI-072 the sign-in and sign-up links of the window follow a plain click only', ({
    assert,
  }) => {
    const chatWindow = read('components/chat/chat_window.tsx')
    assert.match(
      chatWindow,
      /onClick=\{\(event\) => \{\s*if \(!plainClick\(event\)\) return\s*event\.preventDefault\(\)\s*onFollow\(link\.href\)/
    )
    // The full-screen sheet below `md` has no left border; the panel from `md` does.
    assert.include(chatWindow, 'data-[side=right]:border-l-0')
    assert.include(chatWindow, 'data-[side=right]:md:border-l')
  })

  test('T-UI-072 the launcher reads chat again once after a window in which the chats changed, never from a row or a link, and the window tells it at the four places where the chats change', ({
    assert,
  }) => {
    const launcher = read('components/chat/chat_launcher.tsx')
    // One tracker per launcher: started and stopped with it, told when a window opens and closes.
    assert.include(launcher, 'createChatReads(readChat)')
    assert.match(
      launcher,
      /reads\.start\(\)\s*return \(\) => \{\s*mounted\.current = false\s*reads\.stop\(\)/
    )
    assert.match(launcher, /setLoading\(false\)\s*reads\.opened\(\)\s*notify\.current\?\.\(true\)/)
    // The close reads a tick later, outside the `popstate` of Back, and not for a window that closed to follow a link.
    assert.match(
      launcher,
      /window\.setTimeout\(\(\) => \{\s*if \(!mounted\.current\) return\s*notify\.current\?\.\(false\)\s*reads\.closed\(\{ leaving: following\.current \}\)\s*\}, 0\)/
    )
    // A row's window tells nothing: the Messages page reads its own list.
    assert.include(launcher, "onChats={variant === 'row' ? ignoreChats : reads.changed}")
    assert.include(launcher, 'const ignoreChats = () => {}')
    // The launcher makes no read of its own: one function does, and only the tracker calls it.
    assert.notInclude(launcher, 'router.reload')
    assert.lengthOf(launcher.match(/readChat/g) ?? [], 2)

    // The window passes the callback down; the hook tells it at a start, a send, a mark and a right code.
    const chatWindow = read('components/chat/chat_window.tsx')
    assert.include(chatWindow, 'onChats={onChats}')
    assert.include(
      chatWindow,
      'useChatConversation(entry, { signedIn, held, onHold, onChange, onChats })'
    )
    // Its hook is two files: what it reads, and what it writes.
    const hook = `${read('hooks/use_chat_conversation.ts')}\n${read('hooks/use_chat_send.ts')}`
    assert.lengthOf(hook.match(/onChats\(\)/g) ?? [], 4)
    const sent =
      /onChange\(\{\s*kind: 'sent',\s*attemptId: prepared\.next\.id,\s*sentDraft: prepared\.sentDraft,\s*photoIds: prepared\.photoIds,?\s*\}\)\s*onChats\(\)/g
    assert.lengthOf(hook.match(sent) ?? [], 2, 'a start and a send')
    assert.match(
      hook,
      /\.then\(\(outcome\) => \{\s*if \(outcome\.ok\) \{\s*onChats\(\)\s*return\s*\}/
    )
    assert.match(
      hook,
      /codeVerified\.current = true\s*setNotice\(null\)\s*setPhase\('loading'\)\s*onChats\(\)/
    )
  })

  test('T-UI-072 the read asks for chat alone, in the background, with X-Poll, drops an error answer and an answer of another path, and keeps the page’s state', ({
    assert,
  }) => {
    const source = read('lib/read_chat.ts')
    assert.lengthOf(source.match(/router\.reload\(/g) ?? [], 1)
    assert.include(source, "only: ['chat']")
    assert.include(source, "headers: { 'X-Poll': '1' }")
    // An error answer, or none, never takes the page's place; nor does a redirect to another page.
    assert.include(source, 'onHttpException: () => false')
    assert.include(source, 'onNetworkError: () => false')
    assert.match(
      source,
      /onBeforeUpdate: \(answer\) => \{\s*if \(!staysOnPage\(from, answer\.url\)\) router\.cancelAll\(\{ sync: false, prefetch: false \}\)\s*\}/
    )
    assert.include(source, 'const from = window.location.pathname')
    // A reload keeps state and scroll by itself; nothing here undoes it, or reads another prop.
    assert.notMatch(source, /preserveState|preserveScroll|only: \[[^\]]*,/)
  })

  test('T-UI-072 the installed Inertia still calls onBeforeUpdate before it commits a page, does not commit a request that was cancelled there, and cancels a request that has its answer', ({
    assert,
  }) => {
    // `readChat` drops a redirected answer by cancelling there; it rests on the order of these lines
    // of Inertia's own code. If this fails after an upgrade, repeat browser check B (a read that the
    // session's end redirects leaves the page, its form and its address as they are) before changing it.
    const repository = fileURLToPath(new URL('../../../', import.meta.url))
    const core = join(
      dirname(realpathSync(join(repository, 'node_modules/@inertiajs/react'))),
      'core',
      'dist',
      'index.js'
    )
    const source = readFileSync(core, 'utf8')
    // The visit's callback runs with the page about to be set, and `page.set` is told how to ask whether the request was cancelled.
    assert.match(
      source,
      /this\.requestParams\.all\(\)\.onBeforeUpdate\(pageResponse\);[^]*?return page\.set\(pageResponse, \{[^]*?isCancelled: \(\) => this\.requestParams\.wasCancelledAtAll\(\)/
    )
    // `page.set` asks after it has resolved the component, and returns before it commits anything.
    assert.match(
      source,
      /if \(componentId !== this\.componentId \|\| isCancelled\(\)\) \{[^]*?return;\s*\}\s*onCommit\(\);/
    )
    // `cancelAll` reaches the requests in flight, and a request whose answer has come is still cancelled by it.
    assert.match(
      source,
      /cancelAll\(\{ async = true, prefetch = true, sync = true \} = \{\}\) \{\s*if \(async\) \{\s*this\.asyncRequestStream\.cancelInFlight\(\{ prefetch \}\);/
    )
    assert.match(source, /\.forEach\(\(request\) => request\.cancel\(\{ cancelled: true \}\)\)/)
    assert.match(
      source,
      /cancel\(\{ cancelled = false, interrupted = false \}\) \{\s*if \(this\.requestHasFinished\) \{\s*return;\s*\}\s*this\.cancelToken\.abort\(\);\s*this\.requestParams\.markAsCancelled\(\{ cancelled, interrupted \}\);/
    )
    // A request that was cancelled fires no finish events, and its answer calls no `onSuccess`.
    assert.match(
      source,
      /finish\(\) \{\s*if \(this\.requestParams\.wasCancelledAtAll\(\)\) \{\s*return;\s*\}/
    )
    assert.match(
      source,
      /if \(this\.requestParams\.wasCancelledAtAll\(\) && !this\.pageApplied\) \{\s*return;?/
    )
  })

  test('T-UI-072 a background visit closes no menu, search or dialog: only a visit the customer started does', ({
    assert,
  }) => {
    for (const path of [
      'hooks/use_modal_dialog.ts',
      'components/common/category_menu.tsx',
      'components/common/theme_menu.tsx',
    ]) {
      const source = read(path)
      assert.match(
        source,
        /router\.on\('start', \(event\) => \{\s*if \(!event\.detail\.visit\.async\) [a-zA-Z]+\(\)\s*\}\)/,
        path
      )
      assert.notMatch(source, /router\.on\('start', (close|closeAll|onVisit)\)/, path)
    }
  })
})
