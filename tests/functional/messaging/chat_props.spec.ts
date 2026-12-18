import { test } from '@japa/runner'
import type { HttpContext } from '@adonisjs/core/http'
import logger from '@adonisjs/core/services/logger'
import { UserFactory } from '#database/factories/user_factory'
import { chatProp } from '#middleware/inertia_middleware'
import { chatEnabled, resetChatEnabledCache } from '#modules/platform/settings'
import type { SellerContext } from '#modules/shops/queries'
import { testBrowser, type Browser } from '#tests/support/browser'
import { setSetting } from '#tests/support/checkout'
import { minutesAgo, signIn, staffUser } from '#tests/support/courier_http'
import { chatSwitchedOn } from '#tests/support/live'
import { captureLogs } from '#tests/support/logs'
import { insertConversation, insertShop, insertUser } from '#tests/support/schema_rows'
import { countReads, failReads } from '#tests/support/settings'
import { addMember, createOwnerShop, setShopStatus } from '#tests/support/shops'

/*
 * The shared `chat` page prop (docs/09 §13.12 rule 12; docs/07 §4.5, §4.6; chat part C2's
 * screens): `{ enabled, unread, has_conversations, shop_unread, shop_channel }`, which
 * `InertiaMiddleware.share()`
 * gives every page.
 *
 * - T-SHOP-016, the customer's side: a guest gets no counts; a signed-in customer on a storefront or
 *   account page gets `unread`, the number of their conversations with a shop message newer than
 *   `customer_read_at` (or one they never read), and `has_conversations`, whether they have one;
 *   only their own conversations count; on seller and admin pages these stay `null` and `false`,
 *   whoever the user is.
 * - T-SHOP-017, the shop's side: on a seller page, `shop_unread` is the number of the shop's
 *   conversations with a customer message newer than `shop_read_at` (or one the shop never
 *   read), for the owner, a manager and an order fulfiller; a catalog editor and a viewer get
 *   `null`, so do the pages of a shop whose status closes the Messages page, and another shop's
 *   conversations never count.
 * - Both: while `chat_enabled` is off the prop is `{ enabled: false }` with no counts and no chat
 *   query; a render makes one query at most (none for a guest, on admin pages, or for a seller
 *   without the permission), and a failed read serves the counts as empty, with `enabled` as it
 *   was, and logs `inertia.chat_failed` once, by the error's class and nothing else.
 *
 * The page's HTML answers are read as props (`Browser.props`); the query counts and the failed
 * read call `chatProp` with a context of the fields it reads, since a count of queries needs the
 * setting's cache warm and the request's other queries out of the way. The setting's cache
 * outlives a rolled-back test, so each test resets it before and after.
 */

const NO_COUNTS = {
  enabled: true,
  unread: null,
  has_conversations: false,
  shop_unread: null,
  shop_channel: null,
}
const OFF = {
  enabled: false,
  unread: null,
  has_conversations: false,
  shop_unread: null,
  shop_channel: null,
}

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000)

async function propsOf(browser: Browser, path: string) {
  await browser.open(path)
  return browser.props(path)
}

async function chatOn(browser: Browser, path: string) {
  const props = await propsOf(browser, path)
  return props.chat
}

async function newCustomer() {
  const user = await UserFactory.create()
  await user.refresh()
  return { userId: user.id, browser: await signIn(user.id) }
}

type Times = { customer: Date; shop?: Date; customerRead?: Date; shopRead?: Date }

/*
 * A conversation of `customerUserId` with `shopId`, as the columns say: the customer's message at
 * `customer`, the shop's at `shop` once it answered, and the marks each side has read up to.
 * `last_message_at` is the later of the two messages, as the table's check requires.
 */
function conversation(shopId: string, customerUserId: string, times: Times) {
  const shopAt = times.shop ?? null
  const last = shopAt && shopAt > times.customer ? shopAt : times.customer
  return insertConversation(shopId, {
    customer_user_id: customerUserId,
    last_message_at: last,
    last_customer_message_at: times.customer,
    last_shop_message_at: shopAt,
    customer_read_at: times.customerRead ?? null,
    shop_read_at: times.shopRead ?? null,
  })
}

/*
 * The fields `chatProp` reads of a request: the path, the signed-in user and the shop
 * `seller_context` resolved. The real logger stands in for the request's, so the lines it writes
 * can be captured.
 */
function context(url: string, fields: { userId?: string; shop?: SellerContext } = {}) {
  return {
    request: { url: () => url },
    auth: { user: fields.userId ? { id: fields.userId } : undefined },
    shop: fields.shop,
    logger,
  } as unknown as HttpContext
}

function sellerContext(shopId: string, values: Partial<SellerContext> = {}): SellerContext {
  return {
    id: shopId,
    slug: 'a-shop',
    name: 'A shop',
    status: 'active',
    suspensionMode: null,
    actor: 'owner',
    viaRedirect: false,
    ...values,
  }
}

test.group('T-SHOP-016 the shared chat prop for a customer', (group) => {
  group.each.setup(chatSwitchedOn)

  test('T-SHOP-016 a guest gets the switch and no counts', async ({ assert }) => {
    for (const path of ['/', '/men', '/login']) {
      assert.deepEqual(await chatOn(testBrowser(), path), NO_COUNTS, path)
    }
  })

  test('T-SHOP-016 a signed-in customer with no conversation gets 0 and no Messages entry', async ({
    assert,
  }) => {
    const { browser } = await newCustomer()
    assert.deepEqual(await chatOn(browser, '/account'), {
      enabled: true,
      unread: 0,
      has_conversations: false,
      shop_unread: null,
      shop_channel: null,
    })
  })

  test('T-SHOP-016 unread counts the conversations with a shop message newer than the mark, and only the own', async ({
    assert,
  }) => {
    const { userId, browser } = await newCustomer()
    const stranger = await insertUser()
    const answered = ago(10)
    const shops = [
      await insertShop(),
      await insertShop(),
      await insertShop(),
      await insertShop(),
      await insertShop(),
    ]
    // The shop answered after the customer last read: unread.
    await conversation(shops[0], userId, {
      customer: ago(60),
      shop: answered,
      customerRead: ago(30),
    })
    // The customer never read the shop's answer: unread.
    await conversation(shops[1], userId, { customer: ago(60), shop: answered })
    // The customer read the shop's answer, at its own time: not unread.
    await conversation(shops[2], userId, {
      customer: ago(60),
      shop: answered,
      customerRead: answered,
    })
    // The shop has not answered: not unread.
    await conversation(shops[3], userId, { customer: ago(60) })
    // Another customer's unread conversation does not count.
    await conversation(shops[4], stranger, { customer: ago(60), shop: answered })

    assert.deepEqual(await chatOn(browser, '/account'), {
      enabled: true,
      unread: 2,
      has_conversations: true,
      shop_unread: null,
      shop_channel: null,
    })
    // Storefront pages carry the same counts.
    const storefront = await chatOn(browser, '/')
    assert.deepEqual(storefront, {
      enabled: true,
      unread: 2,
      has_conversations: true,
      shop_unread: null,
      shop_channel: null,
    })
  })

  test('T-SHOP-016 one unread conversation is 1, and a customer with only read ones has the entry and no count', async ({
    assert,
  }) => {
    const unread = await newCustomer()
    await conversation(await insertShop(), unread.userId, {
      customer: ago(60),
      shop: ago(5),
      customerRead: ago(20),
    })
    assert.deepEqual(await chatOn(unread.browser, '/account'), {
      enabled: true,
      unread: 1,
      has_conversations: true,
      shop_unread: null,
      shop_channel: null,
    })

    const read = await newCustomer()
    const answered = ago(5)
    await conversation(await insertShop(), read.userId, {
      customer: ago(60),
      shop: answered,
      customerRead: answered,
    })
    assert.deepEqual(await chatOn(read.browser, '/account'), {
      enabled: true,
      unread: 0,
      has_conversations: true,
      shop_unread: null,
      shop_channel: null,
    })
  })

  test('T-SHOP-016 the customer counts stay out of seller and admin pages, whoever the user is', async ({
    assert,
  }) => {
    // An owner who is also a customer of another shop, with an unread answer.
    const owned = await createOwnerShop()
    const owner = await signIn(owned.ownerId)
    await conversation(await insertShop(), owned.ownerId, { customer: ago(60), shop: ago(5) })
    assert.equal(((await chatOn(owner, '/account')) as { unread: number }).unread, 1)
    assert.deepEqual(await chatOn(owner, `/seller/${owned.slug}`), {
      enabled: true,
      unread: null,
      has_conversations: false,
      shop_unread: 0,
      shop_channel: `chat/shops/${owned.shopId}`,
    })

    // A staff member who is also a customer.
    const staffId = await staffUser('platform_admin')
    await conversation(await insertShop(), staffId, { customer: ago(60), shop: ago(5) })
    const staff = await signIn(staffId, minutesAgo(1))
    assert.deepEqual(await chatOn(staff, '/admin/logistics'), NO_COUNTS)
  })

  test('T-SHOP-016 the surface is the whole first segment of the path', async ({ assert }) => {
    const { userId } = await newCustomer()
    await conversation(await insertShop(), userId, { customer: ago(60), shop: ago(5) })
    await chatEnabled()
    for (const path of ['/sellers', '/administrators', '/messages', '/p/some-shirt-abcd2345']) {
      const prop = await chatProp(context(path, { userId }))
      assert.deepEqual(
        prop,
        {
          enabled: true,
          unread: 1,
          has_conversations: true,
          shop_unread: null,
          shop_channel: null,
        },
        path
      )
    }
    for (const path of ['/seller', '/seller/a-shop/orders', '/admin', '/admin/logistics']) {
      assert.deepEqual(await chatProp(context(path, { userId })), NO_COUNTS, path)
    }
  })
})

type StatusCase = { status: string; actor: SellerContext['actor']; shown: boolean }

// The `messages_view` gate: `active` and `suspended` for every member, `pending_review` and `rejected` for the owner, never `closed`.
const STATUS_CASES: StatusCase[] = [
  { status: 'active', actor: 'owner', shown: true },
  { status: 'suspended', actor: 'manager', shown: true },
  { status: 'pending_review', actor: 'owner', shown: true },
  { status: 'rejected', actor: 'owner', shown: true },
  { status: 'pending_review', actor: 'manager', shown: false },
  { status: 'rejected', actor: 'order_fulfiller', shown: false },
  { status: 'closed', actor: 'owner', shown: false },
  { status: 'closed', actor: 'manager', shown: false },
]

test.group('T-SHOP-017 the shared chat prop for a shop', (group) => {
  group.each.setup(chatSwitchedOn)

  test('T-SHOP-017 shop_unread counts the shop conversations with a customer message newer than the mark, and only the shop own', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    const owner = await signIn(shop.ownerId)
    const other = await insertShop()
    // The shop never read: unread.
    await conversation(shop.shopId, await insertUser(), { customer: ago(60) })
    // The customer wrote after the shop's mark: unread.
    await conversation(shop.shopId, await insertUser(), {
      customer: ago(10),
      shopRead: ago(30),
    })
    // The shop read up to the customer's message, at its own time: not unread.
    const wrote = ago(10)
    await conversation(shop.shopId, await insertUser(), { customer: wrote, shopRead: wrote })
    // Another shop's unread conversation does not count.
    await conversation(other, await insertUser(), { customer: ago(60) })

    assert.deepEqual(await chatOn(owner, `/seller/${shop.slug}`), {
      enabled: true,
      unread: null,
      has_conversations: false,
      shop_unread: 2,
      shop_channel: `chat/shops/${shop.shopId}`,
    })
    // Every seller page of the shop carries it.
    assert.equal(
      ((await chatOn(owner, `/seller/${shop.slug}/settings`)) as { shop_unread: number })
        .shop_unread,
      2
    )
  })

  test('T-SHOP-017 the owner, a manager and an order fulfiller get the number; a catalog editor and a viewer get null', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    await conversation(shop.shopId, await insertUser(), { customer: ago(60) })
    const roles = [
      ['owner', 1],
      ['manager', 1],
      ['order_fulfiller', 1],
      ['catalog_editor', null],
      ['viewer', null],
    ] as const
    for (const [role, expected] of roles) {
      const userId = role === 'owner' ? shop.ownerId : await addMember(shop.shopId, role)
      assert.deepEqual(
        await chatOn(await signIn(userId), `/seller/${shop.slug}`),
        {
          enabled: true,
          unread: null,
          has_conversations: false,
          shop_unread: expected,
          shop_channel: expected === null ? null : `chat/shops/${shop.shopId}`,
        },
        role
      )
    }
  })

  test('T-SHOP-017 a suspended shop still shows the number, as its Messages page still opens', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    await conversation(shop.shopId, await insertUser(), { customer: ago(60) })
    await setShopStatus(shop.shopId, 'suspended')
    const owner = await signIn(shop.ownerId)
    assert.equal(
      ((await chatOn(owner, `/seller/${shop.slug}`)) as { shop_unread: number | null }).shop_unread,
      1
    )
  })

  test(
    'T-SHOP-017 only a status that opens the Messages page shows the number: {status} for {actor}'
  )
    .with(STATUS_CASES)
    .run(async ({ assert }, { status, actor, shown }) => {
      const shopId = await insertShop()
      await conversation(shopId, await insertUser(), { customer: ago(60) })
      const prop = await chatProp(
        context('/seller/a-shop', {
          userId: await insertUser(),
          shop: sellerContext(shopId, { status, actor }),
        })
      )
      assert.deepEqual(prop, {
        enabled: true,
        unread: null,
        has_conversations: false,
        shop_unread: shown ? 1 : null,
        shop_channel: shown ? `chat/shops/${shopId}` : null,
      })
    })

  test('T-SHOP-017 a seller page for a shop the context did not resolve gets no number', async ({
    assert,
  }) => {
    // The 404 page of an unknown slug renders through share() with no `ctx.shop`.
    const prop = await chatProp(context('/seller/no-such-shop', { userId: await insertUser() }))
    assert.deepEqual(prop, NO_COUNTS)
  })
})

test.group(
  'T-SHOP-016 and T-SHOP-017 the prop while chat is off, and the queries a render makes',
  (group) => {
    group.each.setup(async () => {
      resetChatEnabledCache()
      return () => resetChatEnabledCache()
    })

    test('T-SHOP-016 with chat off no page shows a count, whoever asks', async ({ assert }) => {
      await setSetting('chat_enabled', false)
      const { userId, browser } = await newCustomer()
      await conversation(await insertShop(), userId, { customer: ago(60), shop: ago(5) })
      const shop = await createOwnerShop()
      await conversation(shop.shopId, await insertUser(), { customer: ago(60) })
      const owner = await signIn(shop.ownerId)

      assert.deepEqual(await chatOn(testBrowser(), '/'), OFF)
      assert.deepEqual(await chatOn(browser, '/account'), OFF)
      assert.deepEqual(await chatOn(browser, '/'), OFF)
      assert.deepEqual(await chatOn(owner, `/seller/${shop.slug}`), OFF)
    })

    test('T-SHOP-016 with chat off no chat query is run, for a customer or a seller', async ({
      assert,
    }) => {
      await setSetting('chat_enabled', false)
      assert.isFalse(await chatEnabled())
      const userId = await insertUser()
      const shop = sellerContext(await insertShop())
      const counting = countReads()
      try {
        assert.deepEqual(await chatProp(context('/', { userId })), OFF)
        assert.deepEqual(await chatProp(context('/seller/a-shop', { userId, shop })), OFF)
        assert.equal(counting.state.reads, 0)
      } finally {
        counting.restore()
      }
    })

    test('T-SHOP-016 a render makes one chat query at most: none for a guest, on admin pages or for a seller without the permission', async ({
      assert,
    }) => {
      await setSetting('chat_enabled', true)
      assert.isTrue(await chatEnabled())
      const userId = await insertUser()
      const shopId = await insertShop()
      const asked = async (url: string, fields: Parameters<typeof context>[1]) => {
        const counting = countReads()
        try {
          await chatProp(context(url, fields))
          return counting.state.reads
        } finally {
          counting.restore()
        }
      }

      assert.equal(await asked('/', {}), 0, 'a guest')
      assert.equal(await asked('/', { userId }), 1, 'a customer on a storefront page')
      assert.equal(await asked('/account', { userId }), 1, 'a customer on an account page')
      assert.equal(await asked('/admin/logistics', { userId }), 0, 'an admin page')
      assert.equal(
        await asked('/seller/a-shop', { userId, shop: sellerContext(shopId) }),
        1,
        'an owner on a seller page'
      )
      assert.equal(
        await asked('/seller/a-shop', {
          userId,
          shop: sellerContext(shopId, { actor: 'catalog_editor' }),
        }),
        0,
        'a catalog editor on a seller page'
      )
      assert.equal(
        await asked('/seller/a-shop', {
          userId,
          shop: sellerContext(shopId, { status: 'closed' }),
        }),
        0,
        'a closed shop'
      )
      assert.equal(
        await asked('/seller/no-such-shop', { userId }),
        0,
        'a seller page without a shop'
      )
    })

    test('T-SHOP-016 a failed read serves no counts, keeps enabled, and logs one line with the error class only', async ({
      assert,
    }) => {
      await setSetting('chat_enabled', true)
      // The switch is read and cached before the database breaks.
      assert.isTrue(await chatEnabled())
      const userId = await insertUser()
      const shopId = await insertShop()
      const failing = failReads()
      try {
        const results: unknown[] = []
        const lines = await captureLogs(async () => {
          results.push(await chatProp(context('/', { userId })))
          results.push(
            await chatProp(context('/seller/a-shop', { userId, shop: sellerContext(shopId) }))
          )
        })
        assert.deepEqual(results, [NO_COUNTS, NO_COUNTS])
        const failures = lines.filter((line) => line.fields.event === 'inertia.chat_failed')
        assert.lengthOf(failures, 2, 'one line for each failed read')
        for (const failure of failures) {
          assert.equal(failure.level, 'error')
          assert.deepEqual(failure.fields, { event: 'inertia.chat_failed', error_class: 'Error' })
        }
        // The message of the error could quote an address or a value, and the line holds no ID.
        const text = JSON.stringify(failures)
        assert.notInclude(text, '10.0.0.7')
        assert.notInclude(text, userId)
        assert.notInclude(text, shopId)
      } finally {
        failing.restore()
      }
    })
  }
)
