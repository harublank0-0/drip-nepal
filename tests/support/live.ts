import { randomUUID } from 'node:crypto'
import transmit from '@adonisjs/transmit/services/main'
import { UserFactory } from '#database/factories/user_factory'
import { liveStreamOpener } from '#modules/platform/live_streams'
import { clientNetwork } from '#modules/platform/rate_limits'
import { resetChatEnabledCache } from '#modules/platform/settings'
import { setSetting } from '#tests/support/checkout'
import { signIn } from '#tests/support/courier_http'
import { forgetKeys, randomIPv4, type Guest } from '#tests/support/identity'

/*
 * Helpers of the live-update tests over HTTP (ADR-0021; 01
 * FR-SHOP-015): an open event stream with its uid, a subscribe for that uid,
 * and a read of what the stream sends. The test server runs in this process,
 * so `transmit` here is the server's own.
 *
 * Since chat part C2 the event stream opens for a signed-in user, with
 * `chat_enabled` on (docs/06 §2.5), so `withStream` takes a signed-in client
 * (`signedInAs`, `newSignedInUser`) and a test that opens one switches chat on
 * first (`chatSwitchedOn`, as a group hook; `switchChatOff` turns it off again in the middle of a
 * test). Since chat part C3 it opens for a
 * guest browser too: `withStream` then takes the headers that carry its `dn_chat`
 * cookie (`withChatCookie` in tests/support/chat_guests.ts), which it sends with
 * the stream and with each subscribe.
 *
 * Every request is made from the client's own network, sent as
 * `X-Forwarded-For` (loopback is a trusted proxy, config/app.ts), and
 * `withStream` deletes that network's `live_ip` key afterwards (docs/10 §3.3).
 * A refusal test must hold an open stream for its uid: Transmit also answers
 * 400 when no stream holds the uid, so without one the 400 proves nothing.
 * `withStream` checks that the server holds the stream before it runs the test,
 * and, when the test is over, waits until the server has forgotten it.
 */

// How long a read of the stream waits for what it wants before it gives up.
const READ_WITHIN_MS = 5_000
// How long the server may take to forget a stream whose client has gone.
const FORGOTTEN_WITHIN_MS = 5_000

// Waits until `condition` is true, looking every 10 ms; false when `milliseconds` have passed first.
export async function until(condition: () => boolean, milliseconds = FORGOTTEN_WITHIN_MS) {
  const deadline = Date.now() + milliseconds
  while (!condition()) {
    if (Date.now() >= deadline) return false
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  return true
}

// The uids of the streams the library holds now.
export function heldStreamUids() {
  return [...transmit.getManager().getAllSubscribers().keys()].map((stream) => stream.getUid())
}

// A client signed in as `userId`, on a client network of its own.
export async function signedInAs(userId: string): Promise<Guest> {
  return { browser: await signIn(userId), ip: randomIPv4() }
}

// A new active user, signed in.
export async function newSignedInUser() {
  const user = await UserFactory.create()
  await user.refresh()
  return { userId: user.id, client: await signedInAs(user.id) }
}

/*
 * A group hook (`group.each.setup(chatSwitchedOn)`): turns `chat_enabled` on inside the test's
 * transaction, which the test rolls back, and forgets the page cache of the setting, which outlives
 * the transaction, before the test and after it.
 */
export async function chatSwitchedOn() {
  await setSetting('chat_enabled', true)
  resetChatEnabledCache()
  return () => resetChatEnabledCache()
}

// Turns `chat_enabled` off in the middle of a test, and forgets the page cache of the setting.
export async function switchChatOff() {
  await setSetting('chat_enabled', false)
  resetChatEnabledCache()
}

export type LiveStream = {
  uid: string
  // The subscribe call for this stream's uid, from the client that opened it.
  subscribe(channel: string): Promise<{ status: number; text: string }>
  /*
   * Reads the stream until `done` is true of all the text read so far, or the time is up; returns
   * that text. A timeout cancels the pending read together with the stream: a read left pending
   * would take the next chunk and drop it, so a second `readUntil` on the same stream could lose
   * what it was waiting for. After a timeout the stream is closed and a later read returns the
   * text read so far.
   */
  readUntil(done: (text: string) => boolean, milliseconds?: number): Promise<string>
}

/*
 * Opens `client`'s event stream with a new uid, runs `run` with it, and
 * closes the stream afterwards, also when `run` throws. `options.headers` are sent with the
 * stream and with the stream's subscribes: a guest's `Cookie` header, for one.
 */
export async function withStream<T>(
  client: Guest,
  run: (stream: LiveStream) => Promise<T>,
  options: { headers?: Record<string, string> } = {}
): Promise<T> {
  const uid = randomUUID()
  const controller = new AbortController()
  try {
    const response = await client.browser.request(`/__transmit/events?uid=${uid}`, {
      headers: { 'X-Forwarded-For': client.ip, 'Accept': 'text/event-stream', ...options.headers },
      signal: controller.signal,
    })
    if (response.status !== 200) throw new Error(`the event stream answered ${response.status}`)
    if (!heldStreamUids().includes(uid)) {
      throw new Error('the server holds no stream for the uid just opened')
    }

    const reader = response.body!.getReader()
    const decoder = new TextDecoder()
    let text = ''
    return await run({
      uid,
      async subscribe(channel) {
        const answer = await client.browser.request('/__transmit/subscribe', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Forwarded-For': client.ip,
            ...options.headers,
          },
          body: JSON.stringify({ uid, channel }),
        })
        return { status: answer.status, text: await answer.text() }
      },
      async readUntil(done, milliseconds = READ_WITHIN_MS) {
        let timer: NodeJS.Timeout | undefined
        const timeout = new Promise<'timeout'>((resolve) => {
          timer = setTimeout(() => resolve('timeout'), milliseconds)
        })
        try {
          while (!done(text)) {
            const chunk = await Promise.race([reader.read(), timeout])
            if (chunk === 'timeout') {
              // Not awaited: the pending read settles as `done` as soon as the cancel starts.
              reader.cancel().catch(() => undefined)
              break
            }
            if (chunk.done) break
            text += decoder.decode(chunk.value, { stream: true })
          }
        } finally {
          clearTimeout(timer)
        }
        return text
      },
    })
  } finally {
    controller.abort()
    // The server forgets the stream when it sees the connection close; a record left would reach the next test.
    await until(() => liveStreamOpener(uid) === null)
    await forgetKeys('live_ip', clientNetwork(client.ip))
  }
}

// The `{ channel, payload }` messages in the text of an event stream, in order (pings and comments included, as they arrive).
export function messagesIn(text: string) {
  const messages: { channel: string; payload: unknown }[] = []
  for (const line of text.split('\n')) {
    if (!line.startsWith('data: ')) continue
    try {
      messages.push(JSON.parse(line.slice('data: '.length)))
    } catch {
      // A line that is not JSON is of no interest to a test of signals.
    }
  }
  return messages
}
