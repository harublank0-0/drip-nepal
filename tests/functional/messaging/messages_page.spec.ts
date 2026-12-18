import { readFile } from 'node:fs/promises'
import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import db from '@adonisjs/lucid/services/db'
import { safeReturnPath } from '#modules/identity/domain/return_path'
import { resetChatEnabledCache } from '#modules/platform/settings'
import { testBrowser } from '#tests/support/browser'
import { call, customer, forgetMade, setSetting } from '#tests/support/checkout'
import { cacheControl, html, visit, type Page } from '#tests/support/inertia_pages'
import { activeShop, listed, type Shop } from '#tests/support/listings'
import { chatSwitchedOn } from '#tests/support/live'
import { insertConversation, messageValues } from '#tests/support/schema_rows'

/*
 * The customer's Messages page, `/messages`, and the entries that lead to it (docs/08 §2.4, §2.7,
 * §3.1 "Chat"; docs/09 §13.12 rules 1 and 12; 02 J-21 step 8; chat part C2's screens). The page
 * renders in the browser in the account layout, so what the server decides is here: who may open
 * it, what its props hold and what the header's markup says. What the browser does once it
 * renders (the rows, focus, the reload when the tab is shown or the window closes) is checked in
 * a browser, and its rule is `tests/unit/ui/list_refresh.spec.ts`.
 *
 * - T-SHOP-016, the page: `/messages` is behind `auth`, so a signed-out visit goes to `/login`
 *   with the page as `return_to`, whatever the chat switch says; a signed-in customer gets
 *   `account/messages`, never stored, with encrypted history (T-SEC-043); its props are
 *   exactly what `listMyConversations` answers, a later page by cursor included, and a
 *   parameter the list refuses is dropped by a redirect. With `chat_enabled` off the page is the
 *   404 page, as an unknown page is.
 * - T-SEC-006: the props hold only the caller's conversations: another customer's, its shop, its
 *   text and its user never reach them, nor does that customer's cursor.
 * - T-SHOP-016, the entries: the storefront header's "Messages" link shows to a signed-in
 *   customer with a conversation and to nobody else, with the red dot and "new replies" in its
 *   name, and the phone's menu button the dot and "Menu, new replies", only while a shop
 *   message is unread; none shows while chat is off. The server HTML carries them, from props,
 *   so the first browser render is the same.
 * - The sources are read for what no render here can show: the page follows no live channel
 *   (R14), never links the shop's page `shop.url`, which does not exist yet, and draws a row as
 *   one `ChatLauncher` of the row variant; the phone menu's entry is in the account links both
 *   menus share.
 *
 * Conversations are written straight into the tables, as the reads' spec does, since the
 * operations that start them are `start_and_send.spec.ts`'s. The limiter keys the customers make
 * are deleted after each test (`forgetMade`, docs/10 §3.3).
 */

const PAGE = '/messages'
const LIST = '/api/v1/conversations'
const NEW_REPLIES = 'Messages, new replies'

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000)

type Customer = Awaited<ReturnType<typeof customer>>
type Times = { customer: Date; shop?: Date; customerRead?: Date }

/*
 * A conversation of `owner` with `shop`, as the columns say: the customer's message `text` at
 * `customer`, the shop's at `shop` once it answered, and the mark the customer has read up to.
 * `last_message_at` is the later of the two, as the table's check requires.
 */
async function conversation(owner: Customer, shop: Shop, text: string, times: Times) {
  const shopAt = times.shop ?? null
  const last = shopAt && shopAt > times.customer ? shopAt : times.customer
  const row = await insertConversation(shop.id, {
    customer_user_id: owner.user.id,
    last_message_at: last,
    last_customer_message_at: times.customer,
    last_shop_message_at: shopAt,
    customer_read_at: times.customerRead ?? null,
  })
  await db
    .table('conversation_messages')
    .insert(messageValues(row, { created_at: times.customer, body: text }))
  return row
}

// The page's own props: the members that are not the shared ones every page carries.
async function ownProps(client: Customer['client'], page: Page | null) {
  const security = await html(client, '/account/security')
  const shared = Object.keys(security.page?.props ?? {})
  return Object.keys(page?.props ?? {}).filter((name) => !shared.includes(name))
}

// The page object of a first visit, with the history flag the account surface sets (T-SEC-043).
const encryptsHistory = (page: Page | null) =>
  (page as (Page & { encryptHistory?: boolean }) | null)?.encryptHistory

async function chatSwitch(on: boolean) {
  await setSetting('chat_enabled', on)
  resetChatEnabledCache()
}

test.group('T-SHOP-016 the Messages page', (group) => {
  group.each.setup(chatSwitchedOn)
  group.each.teardown(forgetMade)

  test(
    'T-SHOP-016 a signed-out visit goes to /login with /messages as return_to, with chat on or off (chat_enabled {chat}) [T-SEC-006]'
  )
    .with([{ chat: true }, { chat: false }])
    .run(async ({ assert }, { chat }) => {
      await chatSwitch(chat)
      const response = await testBrowser().request(PAGE, { headers: { Accept: 'text/html' } })
      await response.arrayBuffer()
      assert.equal(response.status, 302)
      // A redirect carries it too: a crawler is never told the page's address is worth keeping.
      assert.equal(response.headers.get('x-robots-tag'), 'noindex')
      const location = new URL(response.headers.get('location') ?? '', 'http://localhost')
      assert.equal(location.pathname, '/login')
      assert.equal(location.searchParams.get('return_to'), PAGE)
      // The sign-in sends the customer back to the page: the return path is one it accepts.
      assert.equal(safeReturnPath(location.searchParams.get('return_to')), PAGE)
    })

  test('T-SHOP-016 /messages opens as account/messages, never stored, with encrypted history, its props exactly the first page of listMyConversations [T-SEC-043]', async ({
    assert,
  }) => {
    const owner = await customer()
    const kurta = await activeShop()
    const other = await activeShop()
    const product = await listed(kurta, { title: 'Linen kurta' })
    // An answered, unread chat with a card, and a read one without.
    const asked = await conversation(owner, kurta, 'Is M true to size?', {
      customer: ago(60),
      shop: ago(30),
    })
    await db.table('conversation_messages').insert(
      messageValues(asked, {
        kind: 'item',
        body: null,
        client_message_id: null,
        product_id: product.productId,
        created_at: ago(61),
      })
    )
    const read = await conversation(owner, other, 'Do you deliver to Pokhara?', {
      customer: ago(120),
      shop: ago(100),
      customerRead: ago(90),
    })

    const api = await call(owner.client, 'GET', LIST)
    assert.equal(api.status, 200, api.text)
    assert.deepEqual(
      api.body.data.map((item: { id: string }) => item.id),
      [asked.id, read.id]
    )
    // The cases below must hold a card and an unread flag, or they prove nothing.
    assert.equal(api.body.data[0].latest_item.type, 'product')
    assert.isTrue(api.body.data[0].unread)
    assert.isFalse(api.body.data[1].unread)

    const view = await html(owner.client, PAGE)
    assert.equal(view.status, 200)
    assert.equal(view.page?.component, 'account/messages')
    assert.include(cacheControl(view), 'no-store')
    assert.equal(view.headers.get('x-robots-tag'), 'noindex')
    assert.isTrue(encryptsHistory(view.page), 'T-SEC-043')
    // Account pages render in the browser (config/inertia.ts): no server markup of the page.
    assert.notInclude(view.markup, 'Is M true to size?')
    assert.deepEqual(view.page?.props.conversations, api.body.data)
    assert.isNull(view.page?.props.next_cursor)
    assert.sameMembers(await ownProps(owner.client, view.page), ['conversations', 'next_cursor'])

    const visited = await visit(owner.client, PAGE)
    assert.equal(visited.status, 200)
    assert.equal(visited.page.component, 'account/messages')
    assert.include(cacheControl(visited), 'no-store')
    assert.deepEqual(visited.page.props.conversations, api.body.data)
  })

  test('T-SHOP-016 a customer with no conversation gets an empty list, and the page opens', async ({
    assert,
  }) => {
    const { client } = await customer()
    const view = await html(client, PAGE)
    assert.equal(view.status, 200)
    assert.deepEqual(view.page?.props.conversations, [])
    assert.isNull(view.page?.props.next_cursor)
  })

  test('T-SHOP-016 a later page follows the operation’s cursor, the same one it makes', async ({
    assert,
  }) => {
    const owner = await customer()
    const ids: string[] = []
    for (const minute of [30, 20, 10]) {
      const asked = await conversation(owner, await activeShop(), `Asked ${minute}`, {
        customer: ago(minute),
      })
      ids.push(asked.id)
    }

    const firstApi = await call(owner.client, 'GET', `${LIST}?limit=2`)
    const first = await visit(owner.client, `${PAGE}?limit=2`)
    assert.deepEqual(first.page.props.conversations, firstApi.body.data)
    assert.equal(first.page.props.next_cursor, firstApi.body.meta.next_cursor)
    assert.isString(first.page.props.next_cursor)

    const cursor = encodeURIComponent(String(firstApi.body.meta.next_cursor))
    const secondApi = await call(owner.client, 'GET', `${LIST}?limit=2&cursor=${cursor}`)
    const second = await visit(owner.client, `${PAGE}?limit=2&cursor=${cursor}`)
    assert.deepEqual(second.page.props.conversations, secondApi.body.data)
    assert.deepEqual(
      (second.page.props.conversations as { id: string }[]).map((item) => item.id),
      [ids[0]]
    )
    assert.isNull(second.page.props.next_cursor)
  })

  test('T-SHOP-016 a parameter /messages refuses is dropped by a redirect to the page without it', async ({
    assert,
  }) => {
    const { client } = await customer()
    for (const query of ['status=unread', 'limit=0', 'shop_slug=a-shop']) {
      const response = await client.browser.request(`${PAGE}?${query}`, {
        headers: { 'Accept': 'text/html', 'X-Forwarded-For': client.ip },
      })
      await response.arrayBuffer()
      assert.equal(response.status, 302, query)
      assert.equal(response.headers.get('location'), PAGE, query)
    }
  })

  test('T-SHOP-016 with chat off /messages is the 404 page, as an unknown page is, with no conversation in its props', async ({
    assert,
  }) => {
    const owner = await customer()
    await conversation(owner, await activeShop(), 'A private question', { customer: ago(10) })

    await chatSwitch(false)
    const off = await html(owner.client, PAGE)
    const unknown = await html(owner.client, '/no-such-page')
    assert.equal(off.status, 404)
    assert.equal(unknown.status, 404)
    // The 404 of a page that is off is noindex too; an unknown path is not under /messages.
    assert.equal(off.headers.get('x-robots-tag'), 'noindex')
    assert.equal(off.page?.component, 'errors/not_found')
    assert.equal(off.page?.component, unknown.page?.component)
    assert.deepEqual(Object.keys(off.page!.props).sort(), Object.keys(unknown.page!.props).sort())
    assert.deepEqual(off.page?.props.chat, unknown.page?.props.chat)
    assert.isFalse((off.page?.props.chat as { enabled: boolean }).enabled)
    assert.notInclude(JSON.stringify(off.page?.props), 'A private question')
    const visited = await visit(owner.client, PAGE)
    assert.equal(visited.status, 404)
    assert.equal(visited.page.component, 'errors/not_found')
    assert.notProperty(visited.page.props, 'conversations')

    // The switch back on gives the page again.
    await chatSwitch(true)
    const on = await html(owner.client, PAGE)
    assert.equal(on.status, 200)
    assert.equal(on.page?.component, 'account/messages')
  })

  test('T-SEC-006 the props hold only the caller’s conversations: not another customer’s, its shop, its text, its user or its cursor', async ({
    assert,
  }) => {
    const mine = await customer()
    const theirs = await customer()
    const shop = await activeShop()
    const secretShop = await activeShop()
    const moreSecret = await activeShop()
    const own = await conversation(mine, shop, 'My own question', { customer: ago(40) })
    await conversation(mine, moreSecret, 'My second question', { customer: ago(50) })
    const stranger = await conversation(theirs, secretShop, 'A secret about my wedding order', {
      customer: ago(30),
      shop: ago(20),
    })
    await conversation(theirs, moreSecret, 'Another secret', { customer: ago(60) })

    const view = await html(mine.client, PAGE)
    assert.equal(view.status, 200)
    const shown = JSON.stringify(view.page?.props.conversations)
    assert.include(shown, own.id)
    assert.include(shown, 'My own question')
    for (const leak of [
      stranger.id,
      theirs.user.id,
      mine.user.id,
      secretShop.name,
      secretShop.slug,
      'A secret about my wedding order',
      'Another secret',
    ]) {
      assert.notInclude(shown, leak)
    }

    // A cursor that the other customer's list made moves the start inside the caller's own query.
    const theirsApi = await call(theirs.client, 'GET', `${LIST}?limit=1`)
    assert.isString(theirsApi.body.meta.next_cursor)
    const forged = encodeURIComponent(String(theirsApi.body.meta.next_cursor))
    const page = await visit(mine.client, `${PAGE}?limit=1&cursor=${forged}`)
    assert.equal(page.status, 200)
    const forgedText = JSON.stringify(page.page.props.conversations)
    assert.notInclude(forgedText, stranger.id)
    assert.notInclude(forgedText, 'secret')

    // The other customer sees theirs and none of mine.
    const theirsView = await html(theirs.client, PAGE)
    const theirsText = JSON.stringify(theirsView.page?.props.conversations)
    assert.include(theirsText, stranger.id)
    assert.notInclude(theirsText, own.id)
    assert.notInclude(theirsText, 'My own question')
  })
})

// The header of a first visit's markup: the element that holds the entries.
const headerOf = (markup: string) =>
  markup.slice(markup.indexOf('<header'), markup.indexOf('</header>'))
const dots = (header: string) => header.match(/data-new-replies-dot/g)?.length ?? 0
const messagesLink = (header: string) =>
  /<a\b[^>]*href="\/messages"[^>]*>/.exec(header)?.[0] ?? null

test.group('T-SHOP-016 the Messages entries of the storefront header', (group) => {
  group.each.setup(chatSwitchedOn)
  group.each.teardown(forgetMade)

  test('T-SHOP-016 a guest and a customer who never chatted get no entry, no dot and no changed menu name', async ({
    assert,
  }) => {
    const never = await customer()
    // Another customer's unread chat does not light this one.
    const other = await customer()
    await conversation(other, await activeShop(), 'Hello', { customer: ago(60), shop: ago(5) })

    const guest = await html({ browser: testBrowser(), ip: never.client.ip }, '/')
    for (const view of [guest, await html(never.client, '/')]) {
      assert.equal(view.status, 200)
      const header = headerOf(view.markup)
      assert.notInclude(header, '/messages')
      assert.notInclude(header, 'new replies')
      assert.equal(dots(header), 0)
      assert.include(header, '>Menu</span>')
    }
  })

  test('T-SHOP-016 a customer with a conversation gets the link beside their account, and no dot while nothing is unread', async ({
    assert,
  }) => {
    const owner = await customer()
    const answered = ago(5)
    await conversation(owner, await activeShop(), 'Hello', {
      customer: ago(60),
      shop: answered,
      customerRead: answered,
    })

    const view = await html(owner.client, '/')
    const header = headerOf(view.markup)
    const link = messagesLink(header)
    assert.isNotNull(link, 'the Messages link')
    assert.notInclude(link!, 'aria-label')
    assert.include(header, '>Messages</a>')
    // Beside "Your account", before it.
    assert.isBelow(header.indexOf('href="/messages"'), header.indexOf('href="/account"'))
    assert.equal(dots(header), 0)
    assert.notInclude(header, 'new replies')
    assert.include(header, '>Menu</span>')
    const props = view.page?.props.chat as { unread: number; has_conversations: boolean }
    assert.deepEqual([props.unread, props.has_conversations], [0, true])
  })

  test('T-SHOP-016 an unread answer gives the link and the menu button a red dot and “new replies” in their names', async ({
    assert,
  }) => {
    const owner = await customer()
    await conversation(owner, await activeShop(), 'Hello', { customer: ago(60), shop: ago(5) })

    const view = await html(owner.client, '/')
    const header = headerOf(view.markup)
    const link = messagesLink(header)
    assert.isNotNull(link, 'the Messages link')
    assert.include(link!, `aria-label="${NEW_REPLIES}"`)
    // The link's visible text is still "Messages", its dot is hidden from screen readers.
    assert.match(header, /href="\/messages"[^>]*>Messages<span\b[^>]*\bdata-new-replies-dot/)
    for (const dot of header.match(/<span\b[^>]*\bdata-new-replies-dot[^>]*>/g) ?? []) {
      assert.include(dot, 'aria-hidden="true"')
    }
    assert.include(header, '>Menu, new replies</span>')
    assert.notInclude(header, '>Menu</span>')
    assert.equal(dots(header), 2, 'one on the menu button and one on the link')
    assert.equal((view.page?.props.chat as { unread: number }).unread, 1)
  })

  test('T-SHOP-016 while chat is off no entry and no dot show, whatever the customer has', async ({
    assert,
  }) => {
    const owner = await customer()
    await conversation(owner, await activeShop(), 'Hello', { customer: ago(60), shop: ago(5) })
    await chatSwitch(false)

    const view = await html(owner.client, '/')
    const header = headerOf(view.markup)
    assert.notInclude(header, '/messages')
    assert.notInclude(header, 'new replies')
    assert.equal(dots(header), 0)
    assert.include(header, '>Menu</span>')
    assert.deepEqual(view.page?.props.chat, {
      enabled: false,
      unread: null,
      has_conversations: false,
      shop_unread: null,
      shop_channel: null,
    })
  })
})

const read = (path: string) => readFile(app.makePath(path), 'utf8')

// The source without its comments, so a rule about code is not tripped by the prose that explains it.
const code = (source: string) =>
  source.replaceAll(/\/\*[\s\S]*?\*\//g, '').replaceAll(/^\s*\/\/.*$/gm, '')

test.group('T-SHOP-016 what the Messages page’s sources say', () => {
  test('T-SHOP-016 the page follows no live channel, and no storefront file but the chat window imports the live client (docs/09 §13.12 rule 1)', async ({
    assert,
  }) => {
    for (const path of [
      'inertia/pages/account/messages.tsx',
      'inertia/components/chat/conversation_list.tsx',
      'inertia/hooks/use_list_refresh.ts',
    ]) {
      assert.notMatch(
        code(await read(path)),
        /use_live_channel|live_client|useLiveChannel|transmit/i,
        path
      )
    }
    // It reads again when the tab is shown again, and when the window closes.
    const hook = code(await read('inertia/hooks/use_list_refresh.ts'))
    assert.include(hook, "'visibilitychange'")
    const list = code(await read('inertia/components/chat/conversation_list.tsx'))
    assert.match(list, /onOpenChange/)
  })

  test('T-SHOP-016 a row is one ChatLauncher of the row variant, and the shop’s page is never linked (shop.url does not exist yet)', async ({
    assert,
  }) => {
    const list = code(await read('inertia/components/chat/conversation_list.tsx'))
    assert.match(list, /<ChatLauncher[\s\S]*variant="row"/)
    assert.lengthOf(list.match(/<ChatLauncher\b/g) ?? [], 1)
    // The row holds no link and no button of its own: the launcher's button is the one target.
    assert.notMatch(list, /<a\b|<Link\b|<button\b|<Button\b/)
    // Its name is its content, so it holds the visible words (WCAG 2.5.3): no label is handed over, and
    // "unread" is hidden text after the shop's name, the dot decoration.
    assert.notMatch(list, /aria-label|\blabel=/)
    assert.include(list, `<span className="sr-only">{t('chat.list.unread')}</span>`)
    const launcher = code(await read('inertia/components/chat/chat_launcher.tsx'))
    const branch = launcher.slice(
      launcher.indexOf("variant === 'row'"),
      launcher.indexOf("variant === 'text'")
    )
    assert.include(branch, '{children}')
    assert.notInclude(branch, 'aria-label')
    for (const path of [
      'inertia/pages/account/messages.tsx',
      'inertia/components/chat/conversation_list.tsx',
    ]) {
      assert.notMatch(code(await read(path)), /shop\.url/, path)
    }
  })

  test('T-SHOP-016 the phone menu’s Messages entry is in the account links that both menus share, and the menu button’s name is a word of the catalog', async ({
    assert,
  }) => {
    const header = code(await read('inertia/components/common/storefront_header.tsx'))
    const links = header.slice(
      header.indexOf('const accountLinks'),
      header.indexOf('return (\n    <header')
    )
    assert.lengthOf(header.match(/href="\/messages"/g) ?? [], 1)
    assert.include(links, 'href="/messages"')
    assert.include(links, 'chat.has_conversations')
    // The same links are the desktop row and the phone menu's `account`.
    assert.include(header, '<MobileMenu')
    assert.include(header, 'account={accountLinks(SHEET_ACCOUNT_LINK)}')
    const common = JSON.parse(await read('resources/lang/en/common.json')) as Record<string, string>
    assert.equal(common['chat.messages'], 'Messages')
    assert.equal(common['chat.messages_new'], NEW_REPLIES)
    assert.equal(common['chat.menu_new'], 'Menu, new replies')
  })

  test('T-SHOP-016 /messages is behind auth in the account routes, and its history is encrypted', async ({
    assert,
  }) => {
    const routes = code(await read('start/routes/account.ts'))
    assert.match(routes, /router\s*\.get\('\/messages'[\s\S]*?\.use\(middleware\.auth\(\)\)/)
    const config = code(await read('config/inertia.ts'))
    assert.include(config, "'/messages'")
  })
})

type TabCase = {
  label: string
  chat: boolean
  conversation: 'none' | 'read' | 'unread'
  expected: { enabled: boolean; unread: number | null; has_conversations: boolean }
}

// What decides the account tabs' Messages entry: the shared `chat` prop of an account page.
const TAB_CASES: TabCase[] = [
  {
    label: 'a customer who never chatted has no tab',
    chat: true,
    conversation: 'none',
    expected: { enabled: true, unread: 0, has_conversations: false },
  },
  {
    label: 'a customer with a read conversation has the tab, with no dot',
    chat: true,
    conversation: 'read',
    expected: { enabled: true, unread: 0, has_conversations: true },
  },
  {
    label: 'a customer with an unread answer has the tab, with the dot',
    chat: true,
    conversation: 'unread',
    expected: { enabled: true, unread: 1, has_conversations: true },
  },
  {
    label: 'with chat off there is no tab, whatever the customer has',
    chat: false,
    conversation: 'unread',
    expected: { enabled: false, unread: null, has_conversations: false },
  },
]

test.group('T-SHOP-016 the Messages tab of the account pages (R19)', (group) => {
  group.each.setup(chatSwitchedOn)
  group.each.teardown(forgetMade)

  test('T-SHOP-016 {label}')
    .with(TAB_CASES)
    .run(async ({ assert }, { chat, conversation: kind, expected }) => {
      const owner = await customer()
      const answered = ago(5)
      if (kind === 'read') {
        await conversation(owner, await activeShop(), 'Hello', {
          customer: ago(60),
          shop: answered,
          customerRead: answered,
        })
      }
      if (kind === 'unread') {
        await conversation(owner, await activeShop(), 'Hello', {
          customer: ago(60),
          shop: answered,
        })
      }
      await chatSwitch(chat)

      // The tab shows while `has_conversations` and its dot while `unread` is above 0: the
      // account pages carry both, whichever of them the customer opens.
      for (const path of ['/account', '/account/orders', '/account/security']) {
        const view = await html(owner.client, path)
        assert.equal(view.status, 200, path)
        const prop = view.page?.props.chat as Record<string, unknown>
        assert.equal(prop.enabled, expected.enabled, path)
        assert.equal(prop.unread, expected.unread, path)
        assert.equal(prop.has_conversations, expected.has_conversations, path)
      }
    })

  test('T-SHOP-016 the tab follows Orders, is current on /messages, shows there with no conversation, and has the header link’s dot and name', async ({
    assert,
  }) => {
    const nav = code(await read('inertia/components/account/account_nav.tsx'))
    const orders = nav.indexOf('route="account.orders"')
    const messages = nav.indexOf('href="/messages"')
    const addresses = nav.indexOf('route="account.addresses"')
    assert.isTrue(orders > -1 && orders < messages && messages < addresses, 'after Orders')
    assert.include(nav, "component === 'account/messages'")
    // On the page itself the tab is always there; elsewhere it follows the shared prop.
    assert.match(nav, /onMessages \|\| chat\.has_conversations/)
    assert.match(nav, /aria-current=\{onMessages \? 'page' : undefined\}/)
    assert.match(nav, /chat\.unread !== null && chat\.unread > 0/)
    assert.include(nav, '<NewRepliesDot')
    assert.include(nav, "t('common.chat.messages_new')")
    assert.include(nav, "t('common.chat.messages')")
    // The row wraps, so five tabs do not scroll the page sideways at 320 px.
    assert.include(nav, 'flex flex-wrap')
  })

  test('T-SHOP-016 the list reads only while it is the list’s URL, the refresher stops with the page and the launcher always tells it a window closed', async ({
    assert,
  }) => {
    const hook = code(await read('inertia/hooks/use_list_refresh.ts'))
    assert.include(hook, "const LIST_PATH = '/messages'")
    // Another address ends the run at once, before any read is made.
    assert.match(
      hook,
      /if \(window\.location\.pathname !== LIST_PATH\) \{\s*done\(\)\s*return\s*\}\s*router\.reload/
    )
    assert.include(hook, 'refresh.start()')
    assert.include(hook, 'refresh.stop()')
    const launcher = code(await read('inertia/components/chat/chat_launcher.tsx'))
    assert.notInclude(launcher, 'leaving')
    assert.match(launcher, /if \(mounted\.current\) notify\.current\?\.\(false\)/)
  })
})
