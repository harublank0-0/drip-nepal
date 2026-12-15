import { randomUUID } from 'node:crypto'
import transmit from '@adonisjs/transmit/services/main'
import { clientNetwork } from '#modules/platform/rate_limits'
import { forgetKeys, type Guest } from '#tests/support/identity'

/*
 * Helpers of the live-update tests over HTTP (ADR-0021 (proposed); 01
 * FR-SHOP-015): an open event stream with its uid, a subscribe for that uid,
 * and a read of what the stream sends. The test server runs in this process,
 * so `transmit` here is the server's own.
 *
 * Every request is made from the client's own network, sent as
 * `X-Forwarded-For` (loopback is a trusted proxy, config/app.ts), and
 * `withStream` deletes that network's `live_ip` key afterwards (docs/10 §3.3).
 * A refusal test must hold an open stream for its uid: Transmit also answers
 * 400 when no stream holds the uid, so without one the 400 proves nothing.
 * `withStream` checks that the server holds the stream before it runs the test.
 */

// How long a read of the stream waits for what it wants before it gives up.
const READ_WITHIN_MS = 5_000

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
 * closes the stream afterwards, also when `run` throws.
 */
export async function withStream<T>(
  client: Guest,
  run: (stream: LiveStream) => Promise<T>
): Promise<T> {
  const uid = randomUUID()
  const controller = new AbortController()
  try {
    const response = await client.browser.request(`/__transmit/events?uid=${uid}`, {
      headers: { 'X-Forwarded-For': client.ip, 'Accept': 'text/event-stream' },
      signal: controller.signal,
    })
    if (response.status !== 200) throw new Error(`the event stream answered ${response.status}`)
    const held = [...transmit.getManager().getAllSubscribers().keys()].map((stream) =>
      stream.getUid()
    )
    if (!held.includes(uid)) throw new Error('the server holds no stream for the uid just opened')

    const reader = response.body!.getReader()
    const decoder = new TextDecoder()
    let text = ''
    return await run({
      uid,
      async subscribe(channel) {
        const answer = await client.browser.request('/__transmit/subscribe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': client.ip },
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
