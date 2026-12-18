import { setImmediate as nextTurn } from 'node:timers/promises'
import { test } from '@japa/runner'
import type { Signal } from '#shared/ui/live_connection'
import {
  createChannelSubscriber,
  type ChannelSubscriber,
  type LibraryClient,
  type LibrarySubscription,
} from '#shared/ui/live_subscriptions'

/*
 * T-UI-073, the library part (docs/09 §13.12 rules 2 to 5; chat part C2): the calls of one
 * channel on one stream, against a model of `@adonisjs/transmit-client` 1.1.0's `Transmit` and
 * `Subscription` [Verified-repo `src/subscription.ts`, `src/transmit.ts`] that the test answers
 * by hand:
 * - `create()` sends nothing for a subscription that is created, and `delete()` sends nothing
 *   for one that is not created yet;
 * - an accepted `delete()` marks the object deleted and removes it from the client's map, and a
 *   signal is looked up in that map;
 * - a refused one leaves the object as it was.
 *
 * What it proves: a channel released and followed again on the same stream, whenever it is
 * followed again, ends subscribed on the server with its handler on the object the library will
 * look up, and the connection hears an answer for each `subscribe`; and nothing is asked of a
 * stream that is down or closed.
 */

type Pending = { path: 'subscribe' | 'unsubscribe'; channel: string; answer: (ok: boolean) => void }

// The library's side: its subscriptions by channel, and every request waiting for an answer.
function library() {
  const subscriptions = new Map<string, ModelSubscription>()
  const requests: Pending[] = []
  const answered = new WeakSet<Pending>()
  // The subscriber is made after the client, which tells it of the requests.
  const hooks: { subscriber?: ChannelSubscriber } = {}

  function send(path: Pending['path'], channel: string) {
    if (path === 'subscribe') hooks.subscriber?.requestSent(channel)
    return new Promise<boolean>((resolve) => {
      requests.push({
        path,
        channel,
        answer: (ok) => {
          if (path === 'subscribe') hooks.subscriber?.requestAnswered(channel, ok)
          resolve(ok)
        },
      })
    })
  }

  class ModelSubscription implements LibrarySubscription {
    status: 'pending' | 'created' | 'deleted' = 'pending'
    handlers = new Set<(message: never) => void>()
    channel: string
    constructor(channel: string) {
      this.channel = channel
    }
    get isCreated() {
      return this.status === 'created'
    }
    async create() {
      if (this.isCreated) return
      await this.forceCreate()
    }
    async forceCreate() {
      if (await send('subscribe', this.channel)) this.status = 'created'
    }
    async delete() {
      if (this.status === 'deleted' || !this.isCreated) return
      if (!(await send('unsubscribe', this.channel))) return
      this.status = 'deleted'
      subscriptions.delete(this.channel)
    }
    onMessage<T>(handler: (message: T) => void) {
      this.handlers.add(handler as (message: never) => void)
      return () => {
        this.handlers.delete(handler as (message: never) => void)
      }
    }
  }

  const client: LibraryClient = {
    subscription(channel) {
      let found = subscriptions.get(channel)
      if (!found) {
        found = new ModelSubscription(channel)
        subscriptions.set(channel, found)
      }
      return found
    },
  }

  return {
    client,
    hooks,
    requests,
    subscriptions,
    // The oldest request nobody has answered yet.
    next: () => {
      const request = requests.find((candidate) => !answered.has(candidate))
      if (!request) throw new Error('no request is waiting')
      answered.add(request)
      return request
    },
    // The requests asked for so far, by what they were.
    asked: () => requests.map((request) => `${request.path} ${request.channel}`),
    // A signal as the library delivers it: to the handlers of the subscription now in its map.
    deliver: (channel: string, signal: Signal) => {
      for (const handler of subscriptions.get(channel)?.handlers ?? []) {
        const call = handler as (message: Signal) => void
        call(signal)
      }
    },
  }
}

// A subscriber over the model, connected, with what it told the connection.
function stream() {
  const model = library()
  const heard: { signals: [string, Signal][]; answers: [string, boolean][] } = {
    signals: [],
    answers: [],
  }
  const subscriber = createChannelSubscriber(model.client, {
    signal: (channel, signal) => heard.signals.push([channel, signal]),
    subscribed: (channel, accepted) => heard.answers.push([channel, accepted]),
  })
  model.hooks.subscriber = subscriber
  subscriber.setConnected(true)
  // The oldest unanswered request is answered, and the calls waiting for it get their turn.
  async function answer(ok = true) {
    await nextTurn()
    model.next().answer(ok)
    await nextTurn()
  }
  return { ...model, subscriber, heard, answer, settle: () => nextTurn() }
}

const A = 'chat/conversations/a'

test.group('T-UI-073 the calls of one channel, one after the other', () => {
  test('T-UI-073 a first subscribe sends one request, and its answer is the connection’s answer', async ({
    assert,
  }) => {
    const live = stream()
    live.subscriber.subscribe(A)
    await live.settle()
    assert.deepEqual(live.asked(), [`subscribe ${A}`])
    await live.answer(true)
    assert.deepEqual(live.heard.answers, [[A, true]])
    live.deliver(A, { type: 'message' })
    assert.deepEqual(live.heard.signals, [[A, { type: 'message' }]])
  })

  test('T-UI-073 a refused subscribe is answered false, and asking again sends a new request', async ({
    assert,
  }) => {
    const live = stream()
    live.subscriber.subscribe(A)
    await live.answer(false)
    assert.deepEqual(live.heard.answers, [[A, false]])
    live.subscriber.subscribe(A)
    await live.settle()
    assert.deepEqual(live.asked(), [`subscribe ${A}`, `subscribe ${A}`])
    await live.answer(true)
    assert.deepEqual(live.heard.answers, [
      [A, false],
      [A, true],
    ])
  })

  test('T-UI-073 a channel followed again before its unsubscribe is answered is subscribed on a new subscription, and its signals arrive', async ({
    assert,
  }) => {
    const live = stream()
    live.subscriber.subscribe(A)
    await live.answer(true)
    const first = live.subscriptions.get(A)

    live.subscriber.unsubscribe(A)
    await live.settle()
    live.subscriber.subscribe(A)
    await live.settle()
    // The unsubscribe is in flight; the second subscribe waits for it and sends nothing yet.
    assert.deepEqual(live.asked(), [`subscribe ${A}`, `unsubscribe ${A}`])
    assert.isTrue(live.subscriptions.get(A) === first)

    await live.answer(true)
    // The library dropped the first object; the channel is subscribed again on a new one.
    assert.deepEqual(live.asked(), [`subscribe ${A}`, `unsubscribe ${A}`, `subscribe ${A}`])
    assert.isFalse(live.subscriptions.get(A) === first)
    await live.answer(true)
    assert.deepEqual(live.heard.answers, [
      [A, true],
      [A, true],
    ])
    live.deliver(A, { type: 'read' })
    assert.deepEqual(live.heard.signals, [[A, { type: 'read' }]], 'heard once, on the new object')
  })

  test('T-UI-073 a channel released while its subscribe is in flight is unsubscribed after the answer, and followed again it is answered', async ({
    assert,
  }) => {
    const live = stream()
    live.subscriber.subscribe(A)
    await live.settle()
    live.subscriber.unsubscribe(A)
    await live.settle()
    // The unsubscribe would do nothing now (the subscription is not created yet), so it waits.
    assert.deepEqual(live.asked(), [`subscribe ${A}`])
    await live.answer(true)
    assert.deepEqual(live.asked(), [`subscribe ${A}`, `unsubscribe ${A}`])
    await live.answer(true)
    assert.isFalse(live.subscriptions.has(A))
    // No handler is left, and the channel can be followed again.
    live.deliver(A, { type: 'message' })
    assert.deepEqual(live.heard.signals, [])
    live.subscriber.subscribe(A)
    await live.settle()
    assert.lengthOf(live.asked(), 3)
    await live.answer(true)
    assert.deepEqual(live.heard.answers.at(-1), [A, true])
    live.deliver(A, { type: 'message' })
    assert.lengthOf(live.heard.signals, 1)
  })

  test('T-UI-073 a channel released and followed again while its subscribe is in flight stays subscribed, answered, with one handler', async ({
    assert,
  }) => {
    const live = stream()
    live.subscriber.subscribe(A)
    await live.settle()
    live.subscriber.unsubscribe(A)
    live.subscriber.subscribe(A)
    await live.answer(true)
    await live.settle()
    // What was wanted in the end is a subscribed channel: nothing was unsubscribed.
    assert.deepEqual(live.asked(), [`subscribe ${A}`])
    assert.isTrue(live.heard.answers.every(([channel, accepted]) => channel === A && accepted))
    assert.isAtLeast(live.heard.answers.length, 2, 'the second follow was answered too')
    live.deliver(A, { type: 'message' })
    assert.lengthOf(live.heard.signals, 1)
  })

  test('T-UI-073 an unsubscribe the server refused leaves the subscription, which following again reuses and answers at once', async ({
    assert,
  }) => {
    const live = stream()
    live.subscriber.subscribe(A)
    await live.answer(true)
    const first = live.subscriptions.get(A)
    live.subscriber.unsubscribe(A)
    await live.answer(false)
    // The server still holds the channel: no handler is left, but the object is.
    live.deliver(A, { type: 'message' })
    assert.deepEqual(live.heard.signals, [])

    live.subscriber.subscribe(A)
    await live.settle()
    assert.deepEqual(live.asked(), [`subscribe ${A}`, `unsubscribe ${A}`])
    assert.isTrue(live.subscriptions.get(A) === first)
    assert.deepEqual(live.heard.answers.at(-1), [A, true])
    live.deliver(A, { type: 'message' })
    assert.lengthOf(live.heard.signals, 1)
  })

  test('T-UI-073 a subscribe the library sends by itself after a reconnect is the answer to an ask made meanwhile', async ({
    assert,
  }) => {
    const live = stream()
    live.subscriber.subscribe(A)
    await live.answer(true)
    // The stream reconnects: the library subscribes its created channels again, by itself.
    live.subscriber.setConnected(false)
    live.subscriber.setConnected(true)
    void live.subscriptions.get(A)?.forceCreate()
    // The connection asks for the channel at the open; the library's request is still in flight.
    live.subscriber.subscribe(A)
    await live.settle()
    assert.lengthOf(live.asked(), 2)
    assert.lengthOf(live.heard.answers, 1, 'no answer before the library’s request is answered')
    await live.answer(true)
    assert.lengthOf(live.heard.answers, 2)
    assert.deepEqual(live.heard.answers.at(-1), [A, true])
  })

  test('T-UI-073 a refused re-subscribe after a reconnect is reported with its channel', async ({
    assert,
  }) => {
    const live = stream()
    live.subscriber.subscribe(A)
    await live.answer(true)
    void live.subscriptions.get(A)?.forceCreate()
    await live.answer(false)
    assert.deepEqual(live.heard.answers.at(-1), [A, false])
  })
})

test.group('T-UI-073 a stream that is down or closed', () => {
  test('T-UI-073 nothing is asked while the stream is down, and the next ask after it opens is sent', async ({
    assert,
  }) => {
    const live = stream()
    live.subscriber.setConnected(false)
    live.subscriber.subscribe(A)
    await live.settle()
    assert.deepEqual(live.asked(), [])
    assert.isFalse(live.subscriptions.has(A), 'the library was not even asked for the channel')
    live.subscriber.setConnected(true)
    live.subscriber.subscribe(A)
    await live.settle()
    assert.deepEqual(live.asked(), [`subscribe ${A}`])
  })

  test('T-UI-073 nothing is asked once the stream is closed, whatever was queued', async ({
    assert,
  }) => {
    const live = stream()
    live.subscriber.subscribe(A)
    await live.settle()
    live.subscriber.unsubscribe(A)
    live.subscriber.subscribe('chat/shops/b')
    live.subscriber.close()
    await live.answer(true)
    await live.settle()
    assert.deepEqual(live.asked(), [`subscribe ${A}`])
  })

  test('T-UI-073 two channels do not wait for each other', async ({ assert }) => {
    const live = stream()
    live.subscriber.subscribe(A)
    live.subscriber.subscribe('chat/shops/b')
    await live.settle()
    assert.deepEqual(live.asked(), [`subscribe ${A}`, 'subscribe chat/shops/b'])
  })
})
