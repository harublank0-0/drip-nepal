import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import router from '@adonisjs/core/services/router'
import db from '@adonisjs/lucid/services/db'
import transmit from '@adonisjs/transmit/services/main'
import User from '#models/user'
import { SESSION_KEYS, startSession } from '#controllers/support/session'
import {
  SHOP_INBOX_CHANNEL,
  shopInboxChannel,
  shopInboxFollowable,
} from '#modules/messaging/queries'
import { liveStreamOpener } from '#modules/platform/live_streams'
import { clientNetwork } from '#modules/platform/rate_limits'
import { sellerContextById } from '#modules/shops/queries'
import { UserFactory } from '#database/factories/user_factory'
import { testBrowser } from '#tests/support/browser'
import { forgetKeys, guest, postJson, randomIPv4, type Guest } from '#tests/support/identity'
import { chatSwitchedOn, heldStreamUids, messagesIn, withStream } from '#tests/support/live'
import { captureLogs, type LogLine } from '#tests/support/logs'
import { addMember, createOwnerShop, setShopStatus, type OwnerShop } from '#tests/support/shops'

/*
 * Who may follow a shop's chat inbox channel, `chat/shops/{shopId}` (docs/07
 * §4.5; 01 FR-SHOP-015, proposed), at function level and over HTTP:
 * - T-SHOP-011: `shopInboxFollowable` is true for the owner, a manager and an
 *   order fulfiller of an `active` shop (`shop.messages.reply`), false for a
 *   catalog editor, a viewer, a removed member, another shop's owner, an
 *   unknown shop and a value that is not a UUID (which runs no query:
 *   PostgreSQL would refuse the text, so an answer proves it); in a
 *   `suspended` shop, in either mode, the owner, a manager and a fulfiller may,
 *   in a `closed` one nobody, and in a `pending_review` or `rejected` one the
 *   owner only (the `shop.member` column of 07 §4.4). `sellerContextById`
 *   gives `resolveSellerContext`'s answer for an ID.
 * - T-SHOP-011 over HTTP (start/live.ts), with `chat_enabled` on and every stream opened by a
 *   signed-in user (since chat part C2 a signed-out client's `events` request is the empty 400, so
 *   a guest cannot hold a stream to subscribe, and that is the test of the guest's case): a
 *   signed-in owner or manager whose seller session is live subscribes an open event stream to the
 *   channel and receives the signal broadcast on it; an idle seller (`seller_seen_at`
 *   12 hours and a minute old), a signed-in stranger, the owner of another shop, an unknown
 *   shop, the shop's own ID in upper case, and the channel with a leading or a
 *   trailing slash each get the empty 400, with an open stream for the uid, so
 *   the 400 is the refusal and not a missing stream (the two slash forms are
 *   ones Transmit's own matcher would still tie to the rule, so only the
 *   application's check refuses them).
 * - T-SHOP-011 over HTTP, a rule that throws (the shop lookup fails with SQLSTATE 57P01):
 *   Transmit answers the same empty 400 and logs nothing, so start/live.ts logs one
 *   `live.authorise_failed` line at `error` with the pattern, the error class and the SQLSTATE,
 *   and no channel, shop ID, user ID or message.
 * The shop shown in each test is made through the real owner action, and the
 * rows vanish with the test's transaction.
 */

// A sign-in as `seller_context`'s tests make it: the session times can be set in the past.
router.get('/__test__/shop-inbox/sign-in/:id', async (ctx) => {
  const user = await User.findOrFail(ctx.params.id)
  await startSession(ctx, user, user.securityStamp)
  const qs = ctx.request.qs()
  for (const key of [SESSION_KEYS.sellerSeenAt, SESSION_KEYS.authenticatedAt]) {
    if (typeof qs[key] === 'string') ctx.session.put(key, qs[key])
  }
  return { ok: true }
})

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()

// A signed-in browser on its own client network.
async function signedIn(userId: string, query = ''): Promise<Guest> {
  const browser = testBrowser()
  const response = await browser.request(`/__test__/shop-inbox/sign-in/${userId}${query}`)
  await response.text()
  if (response.status !== 200) throw new Error(`sign-in answered ${response.status}`)
  return { browser, ip: randomIPv4() }
}

type Status = Parameters<typeof setShopStatus>[1]
type Mode = Parameters<typeof setShopStatus>[2]

const MAY = ['owner', 'manager', 'order_fulfiller']

// The owner, or a new active member holding `role`.
async function userFor(shop: OwnerShop, role: string) {
  return role === 'owner' ? shop.ownerId : addMember(shop.shopId, role)
}

test.group('T-SHOP-011 who may follow a shop’s inbox', () => {
  test('T-SHOP-011 the channel name is chat/shops/ and the shop ID', async ({ assert }) => {
    const shopId = randomUUID()
    assert.equal(SHOP_INBOX_CHANNEL, 'chat/shops/:shopId')
    assert.equal(shopInboxChannel(shopId), `chat/shops/${shopId}`)
  })

  test('T-SHOP-011 the {role} of an active shop may follow its inbox')
    .with([{ role: 'owner' }, { role: 'manager' }, { role: 'order_fulfiller' }])
    .run(async ({ assert }, { role }) => {
      const shop = await createOwnerShop()
      assert.isTrue(await shopInboxFollowable(await userFor(shop, role), shop.shopId))
    })

  test('T-SHOP-011 the {role} of an active shop may not follow its inbox')
    .with([{ role: 'catalog_editor' }, { role: 'viewer' }])
    .run(async ({ assert }, { role }) => {
      const shop = await createOwnerShop()
      assert.isFalse(await shopInboxFollowable(await userFor(shop, role), shop.shopId))
    })

  test('T-SHOP-011 a removed member may not, whatever the role', async ({ assert }) => {
    const shop = await createOwnerShop()
    for (const role of MAY.slice(1)) {
      const removedId = await addMember(shop.shopId, role, 'removed')
      assert.isFalse(await shopInboxFollowable(removedId, shop.shopId), role)
    }
  })

  test('T-SHOP-011 another shop’s owner and a user with no shop may not', async ({ assert }) => {
    const shop = await createOwnerShop()
    const other = await createOwnerShop()
    const stranger = await UserFactory.create()
    assert.isFalse(await shopInboxFollowable(other.ownerId, shop.shopId))
    assert.isFalse(await shopInboxFollowable(stranger.id, shop.shopId))
    // Membership of one shop gives nothing in another.
    const manager = await addMember(other.shopId, 'manager')
    assert.isFalse(await shopInboxFollowable(manager, shop.shopId))
    assert.isTrue(await shopInboxFollowable(manager, other.shopId))
  })

  test('T-SHOP-011 an unknown shop and a malformed ID may not, and a malformed ID runs no query', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    assert.isFalse(await shopInboxFollowable(shop.ownerId, randomUUID()))
    // Any of these would make PostgreSQL refuse the text if it reached the query.
    for (const value of ['not-a-uuid', '', 'a\u0000b', `${shop.shopId}x`, shop.slug]) {
      assert.isFalse(await shopInboxFollowable(shop.ownerId, value), JSON.stringify(value))
    }
  })

  const STATUSES: { status: Status; mode: Mode; allowed: string[] }[] = [
    { status: 'suspended', mode: 'fulfill_existing', allowed: MAY },
    { status: 'suspended', mode: 'frozen', allowed: MAY },
    { status: 'closed', mode: null, allowed: [] },
    { status: 'pending_review', mode: null, allowed: ['owner'] },
    { status: 'rejected', mode: null, allowed: ['owner'] },
  ]

  test('T-SHOP-011 the roles that may follow the inbox of a {status} shop, mode {mode}')
    .with(STATUSES)
    .run(async ({ assert }, { status, mode, allowed }) => {
      const shop = await createOwnerShop()
      const users = new Map<string, string>()
      for (const role of MAY) users.set(role, await userFor(shop, role))
      await setShopStatus(shop.shopId, status, mode)
      for (const [role, userId] of users) {
        assert.equal(
          await shopInboxFollowable(userId, shop.shopId),
          allowed.includes(role),
          `${status} ${role}`
        )
      }
    })

  test('T-SHOP-011 sellerContextById finds the owner and an active member by ID, never as a redirect', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    const owner = await sellerContextById(shop.shopId, shop.ownerId)
    assert.deepInclude(owner, {
      id: shop.shopId,
      slug: shop.slug,
      status: 'active',
      actor: 'owner',
      viaRedirect: false,
    })
    assert.isNull(owner?.suspensionMode)
    const memberId = await addMember(shop.shopId, 'viewer')
    assert.deepInclude(await sellerContextById(shop.shopId, memberId), {
      id: shop.shopId,
      actor: 'viewer',
      viaRedirect: false,
    })
    const removedId = await addMember(shop.shopId, 'manager', 'removed')
    assert.isNull(await sellerContextById(shop.shopId, removedId))
    assert.isNull(await sellerContextById(randomUUID(), shop.ownerId))
    assert.isNull(await sellerContextById('not-a-uuid', shop.ownerId))
  })
})

/*
 * Makes the shop lookup of `sellerContextById` (the one query that reads `shop_memberships`) fail
 * with SQLSTATE 57P01, as a broken database would, until `restore` is called. Other queries of
 * the same request pass through. The message holds an address, which the log must not carry.
 */
function failShopLookup() {
  const own = Object.hasOwn(db, 'rawQuery')
  const original = db.rawQuery
  db.rawQuery = ((...args: unknown[]) => {
    const sql = args[0]
    if (typeof sql === 'string' && sql.includes('shop_memberships')) {
      throw Object.assign(new Error('could not connect to 10.0.0.7 as app'), { code: '57P01' })
    }
    return Reflect.apply(original, db, args)
  }) as typeof db.rawQuery
  return {
    restore: () => {
      if (own) db.rawQuery = original
      else Reflect.deleteProperty(db, 'rawQuery')
    },
  }
}

type Attempt = { client: Guest; channel: string }

const REFUSED: { label: string; attempt: (shop: OwnerShop) => Promise<Attempt> }[] = [
  {
    label: 'an idle seller',
    attempt: async (shop) => ({
      client: await signedIn(shop.ownerId, `?seller_seen_at=${minutesAgo(12 * 60 + 1)}`),
      channel: shopInboxChannel(shop.shopId),
    }),
  },
  {
    label: 'a signed-in stranger',
    attempt: async (shop) => {
      const stranger = await UserFactory.create()
      return { client: await signedIn(stranger.id), channel: shopInboxChannel(shop.shopId) }
    },
  },
  {
    label: 'the owner of another shop',
    attempt: async (shop) => {
      const other = await createOwnerShop()
      return { client: await signedIn(other.ownerId), channel: shopInboxChannel(shop.shopId) }
    },
  },
  {
    label: 'an unknown shop',
    attempt: async (shop) => ({
      client: await signedIn(shop.ownerId),
      channel: shopInboxChannel(randomUUID()),
    }),
  },
  {
    label: 'the shop ID in upper case',
    attempt: async (shop) => {
      // A UUID with no letter a to f is its own upper case, which would be the lawful channel: take another shop then.
      let target = shop
      while (target.shopId === target.shopId.toUpperCase()) target = await createOwnerShop()
      return {
        client: await signedIn(target.ownerId),
        channel: shopInboxChannel(target.shopId.toUpperCase()),
      }
    },
  },
  {
    label: 'the channel with a leading slash',
    attempt: async (shop) => ({
      client: await signedIn(shop.ownerId),
      channel: `/${shopInboxChannel(shop.shopId)}`,
    }),
  },
  {
    label: 'the channel with a trailing slash',
    attempt: async (shop) => ({
      client: await signedIn(shop.ownerId),
      channel: `${shopInboxChannel(shop.shopId)}/`,
    }),
  },
]

test.group('T-SHOP-011 following a shop’s inbox over HTTP', (group) => {
  group.each.setup(chatSwitchedOn)

  test('T-SHOP-011 a member subscribed to the inbox receives a signal ({role})')
    .with([{ role: 'owner' }, { role: 'manager' }])
    .run(async ({ assert }, { role }) => {
      const shop = await createOwnerShop()
      const client = await signedIn(await userFor(shop, role))
      const channel = shopInboxChannel(shop.shopId)
      await withStream(client, async (stream) => {
        const answer = await stream.subscribe(channel)
        assert.equal(answer.status, 204, answer.text)
        assert.include(transmit.getSubscribersFor(channel), stream.uid)

        const conversationId = randomUUID()
        const signal = { type: 'message', conversation_id: conversationId }
        transmit.broadcast(channel, signal)
        const text = await stream.readUntil((read) => read.includes(conversationId))
        assert.deepEqual(
          messagesIn(text).filter((message) => message.channel === channel),
          [{ channel, payload: signal }]
        )
      })
    })

  test('T-SHOP-011 a rule that throws gets the same empty 400, and one log line with no channel or ID', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    const client = await signedIn(shop.ownerId)
    const channel = shopInboxChannel(shop.shopId)
    await withStream(client, async (stream) => {
      const answers: { status: number; text: string }[] = []
      const failing = failShopLookup()
      let lines: LogLine[]
      try {
        lines = await captureLogs(async () => {
          answers.push(await stream.subscribe(channel))
        })
      } finally {
        failing.restore()
      }
      assert.deepEqual(answers, [{ status: 400, text: '' }])
      assert.notInclude(transmit.getSubscribersFor(channel), stream.uid)

      const failures = lines.filter((line) => line.fields.event === 'live.authorise_failed')
      assert.lengthOf(failures, 1)
      assert.equal(failures[0].level, 'error')
      assert.deepEqual(failures[0].fields, {
        event: 'live.authorise_failed',
        pattern: SHOP_INBOX_CHANNEL,
        error_class: 'Error',
        sql_state: '57P01',
      })
      const logged = JSON.stringify(failures)
      for (const secret of [shop.shopId, shop.ownerId, '10.0.0.7']) {
        assert.notInclude(logged, secret)
      }

      // With the database back, the same subscribe is let in and nothing more is logged.
      const again = await captureLogs(async () => {
        answers.push(await stream.subscribe(channel))
      })
      assert.equal(answers[1].status, 204, answers[1].text)
      assert.deepEqual(
        again.filter((line) => line.fields.event === 'live.authorise_failed'),
        []
      )
    })
  })

  test('T-SHOP-011 a signed-out client’s events answers the empty 400, so a guest holds no stream to follow the inbox with', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    const client = await guest()
    const uid = randomUUID()
    try {
      const response = await client.browser.request(`/__transmit/events?uid=${uid}`, {
        headers: { 'X-Forwarded-For': client.ip, 'Accept': 'text/event-stream' },
      })
      assert.equal(response.status, 400)
      assert.equal(await response.text(), '')
      assert.isNull(liveStreamOpener(uid))
      assert.notInclude(heldStreamUids(), uid)

      // With no stream there is nothing for the guest's subscribe to name.
      const answer = await postJson(client, '/__transmit/subscribe', {
        uid,
        channel: shopInboxChannel(shop.shopId),
      })
      assert.equal(answer.status, 400, answer.text)
      assert.equal(answer.text, '')
      assert.notInclude(transmit.getSubscribersFor(shopInboxChannel(shop.shopId)), uid)
    } finally {
      await forgetKeys('live_ip', clientNetwork(client.ip))
    }
  })

  test('T-SHOP-011 {label} gets the same empty 400 with an open stream')
    .with(REFUSED)
    .run(async ({ assert }, { attempt }) => {
      const shop = await createOwnerShop()
      const { client, channel } = await attempt(shop)
      await withStream(client, async (stream) => {
        const answer = await stream.subscribe(channel)
        assert.equal(answer.status, 400, answer.text)
        assert.equal(answer.text, '')
        assert.notInclude(transmit.getSubscribersFor(channel), stream.uid)
      })
    })
})
