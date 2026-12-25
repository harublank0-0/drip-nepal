import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import type { HttpContext } from '@adonisjs/core/http'
import db from '@adonisjs/lucid/services/db'
import transmit from '@adonisjs/transmit/services/main'
import { conversationChannel, newChatToken, shopInboxChannel } from '#modules/messaging/queries'
import {
  LIVE_STREAM_LIMITS,
  liveDraining,
  liveStreamOpener,
  markLiveDraining,
  reserveLiveStream,
  resetLiveStreams,
  setLiveStreamTimers,
} from '#modules/platform/live_streams'
import { clientNetwork } from '#modules/platform/rate_limits'
import { chatEnabled, resetChatEnabledCache } from '#modules/platform/settings'
import {
  chatGuest,
  chatVisitor,
  forgetChatGuests,
  guestChat,
  withChatCookie,
} from '#tests/support/chat_guests'
import { forgetMade, setSetting, visitor } from '#tests/support/checkout'
import { forgetKeys, guest, postJson, type Guest } from '#tests/support/identity'
import {
  chatSwitchedOn,
  heldStreamUids,
  messagesIn,
  newSignedInUser,
  signedInAs,
  until,
  withStream,
} from '#tests/support/live'
import { captureLogs } from '#tests/support/logs'
import { insertConversation } from '#tests/support/schema_rows'
import { fromTables } from '#tests/support/settings'
import { addMember, createOwnerShop } from '#tests/support/shops'
import { FakeResponse, fakeTimers } from '#tests/support/stream_fakes'
import { openStream } from '#start/routes/live'

/*
 * T-SHOP-014 and T-OPS-028 over HTTP, on the real `/__transmit/*` routes (ADR-0021, chat part C2;
 * docs/07 §4.8 "The `uid`" and "Open streams", docs/06 §2.5 "Streams"; start/routes/live.ts and
 * `#modules/platform/live_streams`). Chat is switched on for every test (`chatSwitchedOn`), and a
 * test that wants it off says so.
 * - T-SHOP-014: a signed-out client's `events` answers the empty 400, logs no `http.error` and
 *   leaves no stream; with a user's stream open, a second `events` with its `uid`, from that user and
 *   from another, answers the empty 400 and the stream keeps its signals; another user's `subscribe`
 *   and `unsubscribe` for that `uid` answer the empty 400 and change nothing (the other user is a
 *   manager of the same shop, who may follow the channel on a stream of their own, so the refusal is
 *   the owner check and not the channel rule); an `unsubscribe` for a `uid` nobody holds answers 400;
 *   once a stream has closed its `uid` is held by nobody and opens again; a `subscribe` or an
 *   `unsubscribe` for a `uid` that nobody holds is refused before the guest's browser row is read.
 * - T-OPS-028: with `chat_enabled` off, and once the process is marked as draining, `events` answers
 *   an empty 503, logs no `http.error` and holds no stream; a user's 21st open stream answers 429
 *   `RATE_LIMITED` as problem details without `Retry-After`, and closing one lets the next open; each
 *   refusal logs one `live.stream_refused` line at `info` whose only field besides the event is
 *   `reason`, and no `uid`, user ID or network. The caps of the user and of the network are filled
 *   with fake responses for the log test, since 100 real streams from one network would meet the
 *   60 requests a minute of `live_ip`; the cap of the user is also met with real streams in its own test.
 * - T-OPS-028, on the age: a real stream is ended at its age, on the fake clock of
 *   `setLiveStreamTimers`, which ends the client's stream, releases its `uid` in the registry and
 *   in the library, and lets the `uid` open again.
 * - T-OPS-028, on `openStream` called with a fake context (`fakeStreamRequest`), for the moments a
 *   request over HTTP cannot be timed to meet: a request whose connection has already closed (its
 *   response is destroyed before the call), or closes while the guest's opener is read, is neither
 *   recorded nor handed to the library, where the library would keep a stream whose `close` has
 *   fired and would never forget it, and it gets no answer; a request still reading `chat_enabled`
 *   when the process is marked as draining, as a SIGTERM then would, or still reading its opener
 *   when it is, is refused as `draining` by the check after the read; and no opener is read while
 *   the process drains or chat is off.
 * - Guests (chat part C3), over HTTP: a guest browser that a known `dn_chat` cookie names opens a
 *   stream as `guest:{visitorId}`, which is its own the way a user's is (T-SHOP-014), has the cap of
 *   20 open streams of its own (T-OPS-028), and a visitor with no cookie, a made-up one, a malformed
 *   one or one whose row is gone gets the empty 400 logged as `no_opener`.
 * The registry itself is tested in tests/unit/platform/live_streams.spec.ts.
 *
 * The streams a test opens are aborted, and its clients' `live_ip` keys deleted, when it is over;
 * the registry is reset then as well, so a failed drain test cannot leave the process refusing every
 * stream for the tests that follow.
 */

const EVENTS = '/__transmit/events'
const SUBSCRIBE = '/__transmit/subscribe'
const UNSUBSCRIBE = '/__transmit/unsubscribe'

// What a test has made and must put back, kept at module level because the hook and the test share it.
let used: Guest[] = []
let opened: { uid: string; controller: AbortController; response?: Response }[] = []
let undo: (() => void | Promise<void>)[] = []

async function prepare() {
  used = []
  opened = []
  undo = []
  const chatBackToOff = await chatSwitchedOn()
  return async () => {
    for (const stream of opened) stream.controller.abort()
    // The server forgets a stream when it sees its connection close.
    await until(() => opened.every((stream) => liveStreamOpener(stream.uid) === null))
    for (const step of [...undo].reverse()) await step()
    for (const client of used) await forgetKeys('live_ip', clientNetwork(client.ip))
    // The limiter keys of the guest browsers the test made.
    await forgetMade()
    await forgetChatGuests()
    resetLiveStreams()
    chatBackToOff()
  }
}

// A client whose `live_ip` key is deleted when the test is over.
function track(client: Guest) {
  used.push(client)
  return client
}

/*
 * An `events` request from `client` for `uid`, with the answer. A stream that opens is closed when
 * the test is over, or by `close()` before. `opened` holds the answer until then: Node's `fetch`
 * closes the connection of a response that is garbage-collected unread, so a stream whose answer the
 * test drops could close at any moment, and give its place under a cap back.
 */
async function open(
  client: Guest,
  uid: string = randomUUID(),
  headers: Record<string, string> = {}
) {
  const controller = new AbortController()
  const entry: (typeof opened)[number] = { uid, controller }
  opened.push(entry)
  track(client)
  const response = await client.browser.request(`${EVENTS}?uid=${uid}`, {
    headers: { 'X-Forwarded-For': client.ip, 'Accept': 'text/event-stream', ...headers },
    signal: controller.signal,
  })
  entry.response = response
  return { response, uid, close: () => controller.abort() }
}

/*
 * Fills `count` places of `opener` on `network` with fake responses, as streams that opened would.
 * They are closed, and so released, when the test is over.
 */
function fill(opener: string, network: string, count: number) {
  const fakes = Array.from({ length: count }, () => {
    const response = new FakeResponse()
    const refusal = reserveLiveStream({
      uid: randomUUID(),
      opener,
      network,
      response: response.response,
    })
    if (refusal !== null) throw new Error(`a place could not be filled: ${refusal}`)
    return response
  })
  undo.push(() => {
    for (const response of fakes) response.close()
  })
}

// How a stream's body ends: 'done' when the server finished it, 'error' when it cut the connection, 'open' after 5 seconds.
async function endOf(reader: ReadableStreamDefaultReader<Uint8Array>) {
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<'open'>((resolve) => {
    timer = setTimeout(() => resolve('open'), 5_000)
  })
  const ended = (async () => {
    try {
      let chunk = await reader.read()
      while (!chunk.done) chunk = await reader.read()
      return 'done' as const
    } catch {
      return 'error' as const
    }
  })()
  try {
    return await Promise.race([ended, timeout])
  } finally {
    clearTimeout(timer)
  }
}

// The user of every fake request below, unless a test says that a guest sends it.
const FAKE_USER_ID = 'fake-stream-user'

/*
 * Who a fake request comes from: a signed-in user, or a browser that sends the `dn_chat` token
 * `token` (null for none). `onCookieRead` runs when the request's cookie is read, which is where
 * `openStream` starts reading its opener, so a test can close the connection or mark the drain
 * while the opener is being read.
 */
type FakeCaller = { userId: string } | { token: string | null; onCookieRead?: () => void }

/*
 * An `events` request as `openStream` sees one, for the tests that call it without the router: a
 * request for `uid`, from `caller` (a signed-in user unless a test says otherwise), from one network,
 * on the response the test gives `context`. `seen` records what `openStream` did: how often it
 * handed the request to the library (`next`), each answer by name with the arguments it was given
 * (none for an empty answer), the fields of each line it logged, and how often the cookie was read.
 */
function fakeStreamRequest(uid: string, caller: FakeCaller = { userId: FAKE_USER_ID }) {
  const seen = {
    next: 0,
    answers: [] as { answer: string; args: unknown[] }[],
    logs: [] as unknown[],
    cookieReads: 0,
  }
  const answer =
    (name: string) =>
    (...args: unknown[]) => {
      seen.answers.push({ answer: name, args })
    }
  const context = (response: FakeResponse) =>
    ({
      request: {
        input: () => uid,
        ip: () => '198.51.100.9',
        plainCookie: () => {
          seen.cookieReads += 1
          if ('onCookieRead' in caller) caller.onCookieRead?.()
          return 'token' in caller ? caller.token : undefined
        },
      },
      response: {
        response: response.response,
        badRequest: answer('badRequest'),
        serviceUnavailable: answer('serviceUnavailable'),
      },
      auth: { user: 'userId' in caller ? { id: caller.userId } : undefined },
      logger: {
        info: (fields: unknown) => {
          seen.logs.push(fields)
        },
      },
    }) as unknown as HttpContext
  const next = async () => {
    seen.next += 1
  }
  return { context, next, seen }
}

const MINUTE = 60_000

const noHttpErrors = (lines: readonly { message: string }[]) =>
  lines.filter((line) => line.message === 'http.error')

test.group('T-SHOP-014 live streams belong to their opener', (group) => {
  group.each.setup(prepare)

  test('T-SHOP-014 a signed-out client’s events answers the empty 400, logs no http.error, and the server holds no stream for the uid', async ({
    assert,
  }) => {
    const client = await guest()
    const uid = randomUUID()
    let status = 0
    let body = 'unread'
    const lines = await captureLogs(async () => {
      const answer = await open(client, uid)
      status = answer.response.status
      body = await answer.response.text()
    })
    assert.equal(status, 400)
    assert.equal(body, '')
    assert.deepEqual(noHttpErrors(lines), [])
    assert.isNull(liveStreamOpener(uid))
    assert.notInclude(heldStreamUids(), uid)
  })

  test('T-SHOP-014 a second events with a held uid, from its own user or from another, answers the empty 400 and the stream keeps its signals', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    const owner = await signedInAs(shop.ownerId)
    const { client: other } = await newSignedInUser()
    const channel = shopInboxChannel(shop.shopId)

    await withStream(owner, async (stream) => {
      const subscribed = await stream.subscribe(channel)
      assert.equal(subscribed.status, 204, subscribed.text)
      for (const [label, client] of [
        ['the stream’s own user', owner],
        ['another user', other],
      ] as const) {
        const second = await open(client, stream.uid)
        assert.equal(second.response.status, 400, label)
        assert.equal(await second.response.text(), '', label)
      }
      assert.equal(liveStreamOpener(stream.uid), `user:${shop.ownerId}`)

      // The first stream is still the one the uid names: it hears what is broadcast on its channel.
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

  test('T-SHOP-014 another user’s subscribe and unsubscribe for a held uid answer the empty 400, and the stream keeps its signals', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    const owner = await signedInAs(shop.ownerId)
    // A manager may follow the inbox, so only the owner of the stream can be the reason for the 400.
    const manager = await signedInAs(await addMember(shop.shopId, 'manager'))
    const channel = shopInboxChannel(shop.shopId)

    await withStream(owner, async (stream) => {
      const subscribed = await stream.subscribe(channel)
      assert.equal(subscribed.status, 204, subscribed.text)

      const refusals = [
        ['the manager’s subscribe', manager, SUBSCRIBE],
        ['the manager’s unsubscribe', manager, UNSUBSCRIBE],
        ['a signed-out client’s subscribe', await guest(), SUBSCRIBE],
        ['a signed-out client’s unsubscribe', await guest(), UNSUBSCRIBE],
      ] as const
      for (const [label, client, path] of refusals) {
        const answer = await postJson(track(client), path, { uid: stream.uid, channel })
        assert.equal(answer.status, 400, label)
        assert.equal(answer.text, '', label)
      }
      assert.include(transmit.getSubscribersFor(channel), stream.uid)

      // The same manager may follow the channel on a stream of their own: the refusals were about the uid.
      await withStream(manager, async (own) => {
        const followed = await own.subscribe(channel)
        assert.equal(followed.status, 204, followed.text)
      })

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

  test('T-SHOP-014 a guest browser’s stream is its own: a second events with its uid, another guest, a signed-in customer (also one holding its cookie) and a visitor with no cookie all answer the empty 400, and the stream keeps its signals', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    const owner = await chatGuest()
    const other = await chatGuest()
    const { client: account, userId } = await newSignedInUser()
    const ownersChat = await guestChat(shop.shopId, { started_visitor_id: owner.id })
    const othersChat = await guestChat(shop.shopId, { started_visitor_id: other.id })
    const accountsChat = await insertConversation(shop.shopId, { customer_user_id: userId })
    const channel = conversationChannel(ownersChat.id)
    const stranger = await guest()

    await withStream(
      owner.client,
      async (stream) => {
        assert.equal(liveStreamOpener(stream.uid), `guest:${owner.id}`)
        const subscribed = await stream.subscribe(channel)
        assert.equal(subscribed.status, 204, subscribed.text)

        // Each caller below may follow the channel it names on a stream of its own, so the refusal
        // of the `uid` is the owner check and not the channel rule; a visitor with no cookie follows none.
        const callers = [
          ['another guest', other.client, other.headers, conversationChannel(othersChat.id)],
          ['a signed-in customer', account, {}, conversationChannel(accountsChat.id)],
          [
            'a signed-in customer holding the owner’s cookie',
            account,
            withChatCookie(account, owner.token),
            conversationChannel(accountsChat.id),
          ],
          ['a visitor with no cookie', stranger, {}, channel],
        ] as const
        for (const [label, client, headers, own] of callers) {
          for (const path of [SUBSCRIBE, UNSUBSCRIBE]) {
            const answer = await postJson(
              track(client),
              path,
              { uid: stream.uid, channel: own },
              headers
            )
            assert.equal(answer.status, 400, `${label} on ${path}`)
            assert.equal(answer.text, '', `${label} on ${path}`)
          }
          // The `uid` cannot be opened again by it either, and the stream it names is still the owner's.
          const second = await open(client, stream.uid, headers)
          assert.equal(second.response.status, 400, label)
          assert.equal(await second.response.text(), '', label)
          assert.equal(liveStreamOpener(stream.uid), `guest:${owner.id}`, label)
        }
        // The owner's own browser sending the `uid` again is refused too: a held `uid` is held.
        const again = await open(owner.client, stream.uid, owner.headers)
        assert.equal(again.response.status, 400)
        assert.include(transmit.getSubscribersFor(channel), stream.uid)

        // The other guest and the customer may follow their own channels on streams of their own.
        await withStream(
          other.client,
          async (own) => {
            const followed = await own.subscribe(conversationChannel(othersChat.id))
            assert.equal(followed.status, 204, followed.text)
          },
          { headers: other.headers }
        )
        await withStream(account, async (own) => {
          const followed = await own.subscribe(conversationChannel(accountsChat.id))
          assert.equal(followed.status, 204, followed.text)
        })

        const signal = { type: 'message', conversation_id: ownersChat.id }
        transmit.broadcast(channel, signal)
        const text = await stream.readUntil((read) => read.includes(ownersChat.id))
        assert.deepEqual(
          messagesIn(text).filter((message) => message.channel === channel),
          [{ channel, payload: signal }]
        )
      },
      { headers: owner.headers }
    )
  })

  test('T-SHOP-014 a subscribe or an unsubscribe for a uid that nobody holds answers the empty 400 without reading the guest’s browser row, while one for a held uid reads it', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    const browser = await chatGuest()
    const chat = await guestChat(shop.shopId, { started_visitor_id: browser.id })
    const channel = conversationChannel(chat.id)
    // The tables a request asks for through `db.from`, which a session's or a limit's reads are not.
    const tablesOf = async (path: string, uid: string) => {
      const reading = fromTables()
      try {
        const answer = await postJson(
          track(browser.client),
          path,
          { uid, channel },
          browser.headers
        )
        return { answer, tables: [...reading.seen] }
      } finally {
        reading.restore()
      }
    }

    await withStream(
      browser.client,
      async (stream) => {
        for (const path of [SUBSCRIBE, UNSUBSCRIBE]) {
          // A `uid` that nobody holds: the 400, and the browser's row is not read.
          const unheld = await tablesOf(path, randomUUID())
          assert.equal(unheld.answer.status, 400, path)
          assert.equal(unheld.answer.text, '', path)
          assert.notInclude(unheld.tables, 'chat_visitors', path)
          // The control, which makes the test able to fail: the held `uid` of the same browser reads its row.
          const held = await tablesOf(path, stream.uid)
          assert.equal(held.answer.status, 204, `${path}: ${held.answer.text}`)
          assert.include(held.tables, 'chat_visitors', path)
        }
      },
      { headers: browser.headers }
    )
  })

  test('T-SHOP-014 an unsubscribe for a uid nobody holds answers 400', async ({ assert }) => {
    const { client } = await newSignedInUser()
    const uid = randomUUID()
    const channel = shopInboxChannel(randomUUID())
    assert.isNull(liveStreamOpener(uid))
    const answer = await postJson(track(client), UNSUBSCRIBE, { uid, channel })
    assert.equal(answer.status, 400, answer.text)
    assert.equal(answer.text, '')
  })

  test('T-SHOP-014 once the stream closes, liveStreamOpener is null and the same uid opens again', async ({
    assert,
  }) => {
    const { client, userId } = await newSignedInUser()
    const uid = randomUUID()

    const first = await open(client, uid)
    assert.equal(first.response.status, 200)
    assert.equal(liveStreamOpener(uid), `user:${userId}`)

    first.close()
    assert.isTrue(
      await until(() => liveStreamOpener(uid) === null),
      'the server still holds the stream'
    )
    assert.notInclude(heldStreamUids(), uid)

    const second = await open(client, uid)
    assert.equal(second.response.status, 200)
    assert.equal(liveStreamOpener(uid), `user:${userId}`)
  })
})

type Refusal = {
  reason: string
  status: number
  // Sets up the case, and answers who asks, for which uid, and the values the log line must not hold.
  setUp: () => Promise<{ client: Guest; uid: string; secrets: string[] }>
}

const REFUSALS: Refusal[] = [
  {
    reason: 'draining',
    status: 503,
    setUp: async () => {
      const { client, userId } = await newSignedInUser()
      markLiveDraining()
      return { client, uid: randomUUID(), secrets: [userId] }
    },
  },
  {
    reason: 'chat_disabled',
    status: 503,
    setUp: async () => {
      const { client, userId } = await newSignedInUser()
      await setSetting('chat_enabled', false)
      resetChatEnabledCache()
      return { client, uid: randomUUID(), secrets: [userId] }
    },
  },
  {
    reason: 'no_opener',
    status: 400,
    setUp: async () => ({ client: await guest(), uid: randomUUID(), secrets: [] }),
  },
  {
    reason: 'uid_held',
    status: 400,
    setUp: async () => {
      const { client, userId } = await newSignedInUser()
      const held = await open(client)
      if (held.response.status !== 200)
        throw new Error(`the first stream answered ${held.response.status}`)
      return { client, uid: held.uid, secrets: [userId] }
    },
  },
  {
    reason: 'opener_cap',
    status: 429,
    setUp: async () => {
      const { client, userId } = await newSignedInUser()
      fill(`user:${userId}`, '203.0.113.200', LIVE_STREAM_LIMITS.perOpener)
      return { client, uid: randomUUID(), secrets: [userId] }
    },
  },
  {
    reason: 'network_cap',
    status: 429,
    setUp: async () => {
      const { client, userId } = await newSignedInUser()
      // Five other openers at their own cap fill the network of the client.
      const openers = LIVE_STREAM_LIMITS.perNetwork / LIVE_STREAM_LIMITS.perOpener
      for (let n = 1; n <= openers; n++) {
        fill(`user:filler-${n}`, clientNetwork(client.ip), LIVE_STREAM_LIMITS.perOpener)
      }
      return { client, uid: randomUUID(), secrets: [userId] }
    },
  },
]

test.group('T-OPS-028 open live streams over HTTP', (group) => {
  group.each.setup(prepare)

  test('T-OPS-028 with chat_enabled off, events answers an empty 503, logs no http.error and holds no stream', async ({
    assert,
  }) => {
    const { client } = await newSignedInUser()
    await setSetting('chat_enabled', false)
    resetChatEnabledCache()
    const uid = randomUUID()
    let status = 0
    let body = 'unread'
    const lines = await captureLogs(async () => {
      const answer = await open(client, uid)
      status = answer.response.status
      body = await answer.response.text()
    })
    assert.equal(status, 503)
    assert.equal(body, '')
    assert.deepEqual(noHttpErrors(lines), [])
    assert.isNull(liveStreamOpener(uid))
    assert.notInclude(heldStreamUids(), uid)
  })

  test('T-OPS-028 once the process is marked as draining, events answers an empty 503, logs no http.error and holds no stream', async ({
    assert,
  }) => {
    const { client } = await newSignedInUser()
    const uid = randomUUID()
    markLiveDraining()
    undo.push(() => resetLiveStreams())
    let status = 0
    let body = 'unread'
    const lines = await captureLogs(async () => {
      const answer = await open(client, uid)
      status = answer.response.status
      body = await answer.response.text()
    })
    assert.equal(status, 503)
    assert.equal(body, '')
    assert.deepEqual(noHttpErrors(lines), [])
    assert.isNull(liveStreamOpener(uid))
    assert.notInclude(heldStreamUids(), uid)
  })

  test('T-OPS-028 a user’s 21st open stream answers 429 RATE_LIMITED as problem details without Retry-After, and closing one lets the next open', async ({
    assert,
  }) => {
    const { client } = await newSignedInUser()

    const held: Awaited<ReturnType<typeof open>>[] = []
    for (let n = 1; n <= LIVE_STREAM_LIMITS.perOpener; n++) {
      const stream = await open(client)
      assert.equal(stream.response.status, 200, `stream ${n}`)
      held.push(stream)
    }

    const refused = await open(client)
    assert.equal(refused.response.status, 429)
    assert.include(refused.response.headers.get('content-type') ?? '', 'application/problem+json')
    assert.isNull(refused.response.headers.get('retry-after'))
    const problem = (await refused.response.json()) as Record<string, unknown>
    assert.equal(problem.code, 'RATE_LIMITED')
    assert.equal(problem.status, 429)
    assert.notProperty(problem, 'retry_after_seconds')
    assert.isNull(liveStreamOpener(refused.uid), 'the refused stream is not held')

    // A place frees when one of the open streams closes, and then only one.
    held[0].close()
    assert.isTrue(
      await until(() => liveStreamOpener(held[0].uid) === null),
      'the server still holds the stream that was closed'
    )
    const next = await open(client)
    assert.equal(next.response.status, 200)
    const over = await open(client)
    assert.equal(over.response.status, 429)
    assert.equal(((await over.response.json()) as Record<string, unknown>).code, 'RATE_LIMITED')
  })

  test('T-OPS-028 a real stream is ended at its age: the client’s stream ends, the uid is released in the registry and the library, and the same uid opens again', async ({
    assert,
  }) => {
    const { client, userId } = await newSignedInUser()
    // The clock is the registry's own, so the age passes by hand; it is put back, after the streams are released, when the test is over.
    const clock = fakeTimers()
    resetLiveStreams()
    setLiveStreamTimers(clock.timers)
    undo.push(() => setLiveStreamTimers(null))

    const uid = randomUUID()
    const stream = await open(client, uid)
    assert.equal(stream.response.status, 200)
    assert.equal(liveStreamOpener(uid), `user:${userId}`)
    assert.include(heldStreamUids(), uid)
    assert.equal(clock.pendingTimeouts(), 1, 'one age timer, on the fake clock')
    const reader = stream.response.body!.getReader()

    // The latest age is 35 minutes: by then every stream has been ended.
    clock.tick(35 * MINUTE)
    assert.equal(await endOf(reader), 'done', 'the client’s stream is still open at its age')
    assert.isTrue(
      await until(() => liveStreamOpener(uid) === null),
      'the registry still holds the uid'
    )
    assert.isTrue(
      await until(() => !heldStreamUids().includes(uid)),
      'the library still holds the uid'
    )
    assert.equal(clock.pendingIntervals(), 0, 'the last stream stops the count')

    const again = await open(client, uid)
    assert.equal(again.response.status, 200)
    assert.equal(liveStreamOpener(uid), `user:${userId}`)
  })

  test('T-OPS-028 a request whose connection has already closed reaches neither the registry nor the library, and gets no answer', async ({
    assert,
  }) => {
    const uid = randomUUID()
    const { context, next, seen } = fakeStreamRequest(uid)

    // The control: a response that is still open is admitted, recorded and handed to the library.
    const live = new FakeResponse()
    undo.push(() => live.close())
    await openStream(context(live), next)
    assert.equal(seen.next, 1)
    assert.equal(liveStreamOpener(uid), `user:${FAKE_USER_ID}`)
    live.close()
    assert.isNull(liveStreamOpener(uid))

    // The response of a request whose client has gone: `close` has fired, so nothing would ever release a stream.
    const gone = new FakeResponse()
    gone.close()
    const result = await openStream(context(gone), next)
    assert.isUndefined(result)
    assert.equal(seen.next, 1, 'the library is not reached')
    assert.deepEqual(seen.answers, [], 'nobody is answered')
    assert.deepEqual(seen.logs, [], 'and nothing is logged')
    assert.isNull(liveStreamOpener(uid))
    assert.notInclude(heldStreamUids(), uid)
  })

  test('T-OPS-028 a request still reading chat_enabled when the process is marked as draining is refused as draining after the read, with one empty 503, and reaches neither the registry nor the library', async ({
    assert,
  }) => {
    const uid = randomUUID()
    const { context, next, seen } = fakeStreamRequest(uid)
    // Only a reset clears the mark, so the registry is reset when the test is over, as in the drain test above.
    undo.push(() => resetLiveStreams())
    assert.isFalse(liveDraining(), 'the process is not draining when the request arrives')

    // `chatEnabled()` answers through a promise even from a warm cache, so the call below has passed
    // the first drain check and waits on the read when the mark lands, as when SIGTERM comes then.
    const pending = openStream(context(new FakeResponse()), next)
    markLiveDraining()
    await pending

    assert.equal(seen.next, 0, 'the library is not reached')
    assert.deepEqual(
      seen.answers,
      [{ answer: 'serviceUnavailable', args: [] }],
      'one empty 503, and no other answer'
    )
    assert.deepEqual(seen.logs, [{ event: 'live.stream_refused', reason: 'draining' }])
    assert.isNull(liveStreamOpener(uid), 'the registry holds no stream for the uid')
  })

  test('T-OPS-028 a guest browser’s 21st open stream answers 429 RATE_LIMITED as problem details without Retry-After, and another guest browser’s stream still opens', async ({
    assert,
  }) => {
    const first = await chatGuest()
    const second = await chatGuest()

    for (let n = 1; n <= LIVE_STREAM_LIMITS.perOpener; n++) {
      const stream = await open(first.client, randomUUID(), first.headers)
      assert.equal(stream.response.status, 200, `stream ${n}`)
      assert.equal(liveStreamOpener(stream.uid), `guest:${first.id}`)
    }
    const refused = await open(first.client, randomUUID(), first.headers)
    assert.equal(refused.response.status, 429)
    assert.include(refused.response.headers.get('content-type') ?? '', 'application/problem+json')
    assert.isNull(refused.response.headers.get('retry-after'))
    assert.equal(((await refused.response.json()) as Record<string, unknown>).code, 'RATE_LIMITED')
    assert.isNull(liveStreamOpener(refused.uid), 'the refused stream is not held')

    // The cap is the browser's own: another guest browser, on another network, opens.
    const other = await open(second.client, randomUUID(), second.headers)
    assert.equal(other.response.status, 200)
    assert.equal(liveStreamOpener(other.uid), `guest:${second.id}`)
  })

  test(
    'T-OPS-028 events from {who} answers the empty 400, logs one no_opener line with its reason only, and holds no stream'
  )
    .with([
      { who: 'a visitor with no cookie', token: async () => null },
      { who: 'a made-up token', token: async () => newChatToken() },
      { who: 'a malformed cookie', token: async () => 'not-a-token' },
      {
        who: 'the token of a browser whose row is gone',
        token: async () => {
          const gone = await chatVisitor()
          await db.from('chat_visitors').where('id', gone.id).delete()
          return gone.token
        },
      },
    ])
    .run(async ({ assert }, { token }) => {
      const client = await visitor()
      const cookie = await token()
      const uid = randomUUID()
      let status = 0
      let body = 'unread'
      const lines = await captureLogs(async () => {
        const answer = await open(client, uid, withChatCookie(client, cookie))
        status = answer.response.status
        body = await answer.response.text()
      })

      assert.equal(status, 400)
      assert.equal(body, '')
      assert.isNull(liveStreamOpener(uid))
      assert.notInclude(heldStreamUids(), uid)
      assert.deepEqual(noHttpErrors(lines), [])
      const refusals = lines.filter((line) => line.fields.event === 'live.stream_refused')
      assert.lengthOf(refusals, 1)
      assert.equal(refusals[0].level, 'info')
      assert.deepEqual(refusals[0].fields, { event: 'live.stream_refused', reason: 'no_opener' })
      const logged = JSON.stringify(refusals)
      for (const secret of [uid, client.ip, clientNetwork(client.ip)]) {
        assert.notInclude(logged, secret)
      }
      if (cookie !== null) assert.notInclude(logged, cookie)
    })

  test('T-OPS-028 a guest browser’s request whose connection closes while its opener is read reaches neither the registry nor the library, and gets no answer', async ({
    assert,
  }) => {
    const browser = await chatVisitor()
    const uid = randomUUID()
    const response = new FakeResponse()
    const { context, next, seen } = fakeStreamRequest(uid, {
      token: browser.token,
      onCookieRead: () => response.close(),
    })

    const result = await openStream(context(response), next)
    assert.isUndefined(result)
    assert.equal(seen.cookieReads, 1, 'the opener was read, and the connection closed meanwhile')
    assert.equal(seen.next, 0, 'the library is not reached')
    assert.deepEqual(seen.answers, [], 'nobody is answered')
    assert.deepEqual(seen.logs, [], 'and nothing is logged')
    assert.isNull(liveStreamOpener(uid))
    assert.notInclude(heldStreamUids(), uid)

    // The control: the same request on a connection that stays open is the guest's stream.
    const live = new FakeResponse()
    undo.push(() => live.close())
    const control = fakeStreamRequest(uid, { token: browser.token })
    await openStream(control.context(live), control.next)
    assert.equal(control.seen.next, 1)
    assert.equal(liveStreamOpener(uid), `guest:${browser.id}`)
  })

  test('T-OPS-028 a guest browser’s request still reading its opener when the process is marked as draining is refused as draining after the read, with one empty 503, and reaches neither the registry nor the library', async ({
    assert,
  }) => {
    const browser = await chatVisitor()
    const uid = randomUUID()
    // Only a reset clears the mark, so the registry is reset when the test is over.
    undo.push(() => resetLiveStreams())
    const { context, next, seen } = fakeStreamRequest(uid, {
      token: browser.token,
      onCookieRead: () => markLiveDraining(),
    })
    assert.isFalse(liveDraining(), 'the process is not draining when the request arrives')

    await openStream(context(new FakeResponse()), next)

    assert.equal(seen.cookieReads, 1, 'the opener was read, and the drain began meanwhile')
    assert.equal(seen.next, 0, 'the library is not reached')
    assert.deepEqual(seen.answers, [{ answer: 'serviceUnavailable', args: [] }])
    assert.deepEqual(seen.logs, [{ event: 'live.stream_refused', reason: 'draining' }])
    assert.isNull(liveStreamOpener(uid), 'the registry holds no stream for the uid')
  })

  test('T-OPS-028 no opener is read while the process drains or chat is off, nor when a drain begins while chat_enabled is read', async ({
    assert,
  }) => {
    const browser = await chatVisitor()
    const refusedBefore = async (reason: string) => {
      const { context, next, seen } = fakeStreamRequest(randomUUID(), { token: browser.token })
      await openStream(context(new FakeResponse()), next)
      assert.equal(seen.cookieReads, 0, `${reason}: no opener is read`)
      assert.equal(seen.next, 0, reason)
      assert.deepEqual(seen.answers, [{ answer: 'serviceUnavailable', args: [] }], reason)
      assert.deepEqual(seen.logs, [{ event: 'live.stream_refused', reason }], reason)
    }

    undo.push(() => resetLiveStreams())
    markLiveDraining()
    await refusedBefore('draining')
    resetLiveStreams()

    await setSetting('chat_enabled', false)
    resetChatEnabledCache()
    await refusedBefore('chat_disabled')

    await setSetting('chat_enabled', true)
    resetChatEnabledCache()
    assert.isTrue(await chatEnabled())
    const { context, next, seen } = fakeStreamRequest(randomUUID(), { token: browser.token })
    const pending = openStream(context(new FakeResponse()), next)
    markLiveDraining()
    await pending
    assert.equal(seen.cookieReads, 0, 'a drain during the setting read: no opener is read')
    assert.equal(seen.next, 0)
    assert.deepEqual(seen.logs, [{ event: 'live.stream_refused', reason: 'draining' }])
  })

  test(
    'T-OPS-028 a refusal because of {reason} logs one live.stream_refused line with its reason only'
  )
    .with(REFUSALS)
    .run(async ({ assert }, { reason, status, setUp }) => {
      const { client, uid, secrets } = await setUp()
      let answered = 0
      let body = 'unread'
      const lines = await captureLogs(async () => {
        const answer = await open(client, uid)
        answered = answer.response.status
        body = await answer.response.text()
      })

      assert.equal(answered, status, body)
      if (status === 429) assert.include(body, 'RATE_LIMITED')
      else assert.equal(body, '', 'an empty answer')

      const refusals = lines.filter((line) => line.fields.event === 'live.stream_refused')
      assert.lengthOf(refusals, 1)
      assert.equal(refusals[0].level, 'info')
      assert.deepEqual(refusals[0].fields, { event: 'live.stream_refused', reason })
      const logged = JSON.stringify(refusals)
      for (const secret of [uid, client.ip, clientNetwork(client.ip), ...secrets]) {
        assert.notInclude(logged, secret)
      }
    })
})
