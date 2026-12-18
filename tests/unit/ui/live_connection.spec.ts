import { test } from '@japa/runner'
import {
  createLiveConnection,
  renewDelay,
  RENEW_DELAYS_MS,
  type LiveState,
  type LiveStream,
  type Signal,
  type StreamEvents,
} from '#shared/ui/live_connection'

/*
 * T-UI-073, the browser's live client (docs/09 §13.12 rules 2 to 5; chat part C2): the rules of
 * `shared/ui/live_connection.ts` against a stream the test drives by hand, with no browser and no
 * library. What the library does with the real stream (the `uid` in the URL, the answers of
 * `events`, the fifth failed reconnect) is the adapter's, `inertia/lib/live_client.ts`, and
 * `docs/09` §13.12 names how it was read.
 *
 * - The renewal delays are 1, 2, 4, 8, 16 and 32 seconds, then 60 for every later failure, and
 *   start again once a stream opens.
 * - A stream that closes for good makes a new one, with a new `uid`, after that delay; the old
 *   stream's late words are ignored.
 * - Each channel's `onReconnect` runs once the channel is subscribed again after a reconnect or a
 *   renewal, after the answer and not before, and never after a first open.
 * - Releasing the last channel closes the connection, and the next channel makes a new one.
 */

type FakeStream = LiveStream & {
  uid: string
  events: StreamEvents
  asked: string[]
  unsubscribed: string[]
  closed: boolean
}

// A connection over fake streams: every stream made, every wait asked for, and a `uid` count.
function harness() {
  const streams: FakeStream[] = []
  const timers: { run: () => void; delay: number; cancelled: boolean }[] = []
  let counter = 0
  const connection = createLiveConnection({
    uid: () => {
      counter += 1
      return `uid-${counter}`
    },
    open: (uid, events) => {
      const stream: FakeStream = {
        uid,
        events,
        asked: [],
        unsubscribed: [],
        closed: false,
        subscribe: (channel) => stream.asked.push(channel),
        unsubscribe: (channel) => stream.unsubscribed.push(channel),
        close: () => {
          stream.closed = true
        },
      }
      streams.push(stream)
      return stream
    },
    schedule: (run, delay) => {
      const timer = { run, delay, cancelled: false }
      timers.push(timer)
      return () => {
        timer.cancelled = true
      }
    },
  })
  return {
    connection,
    streams,
    timers,
    // The waits still pending, in the order they were asked for.
    pending: () => timers.filter((timer) => !timer.cancelled),
    // The newest stream.
    latest: () => streams[streams.length - 1],
    // The newest pending wait runs: the replacement stream is made.
    elapse: () => {
      const timer = timers.filter((candidate) => !candidate.cancelled).pop()
      if (!timer) throw new Error('no wait is pending')
      timer.cancelled = true
      timer.run()
    },
  }
}

// A page following a channel: what it was told, in order.
function page() {
  const told: string[] = []
  const signals: Signal[] = []
  return {
    told,
    signals,
    states: () => told.filter((entry) => entry.startsWith('state:')).map((s) => s.slice(6)),
    reads: () => told.filter((entry) => entry === 'read').length,
    handlers: {
      onSignal: (signal: Signal) => {
        signals.push(signal)
      },
      onReconnect: () => {
        told.push('read')
      },
      onState: (state: LiveState) => {
        told.push(`state:${state}`)
      },
    },
  }
}

// The stream opened and the server answered each channel it was asked for at that open.
function openAndSubscribe(stream: FakeStream, accepted = true) {
  const before = stream.asked.length
  stream.events.opened()
  for (const channel of stream.asked.slice(before)) stream.events.subscribed(channel, accepted)
}

test.group('T-UI-073 the renewal delays', () => {
  test('T-UI-073 the delays are 1, 2, 4, 8, 16 and 32 seconds, then 60 for every later failure', ({
    assert,
  }) => {
    assert.deepEqual(RENEW_DELAYS_MS, [1000, 2000, 4000, 8000, 16000, 32000, 60000])
    const delays = [1, 2, 3, 4, 5, 6, 7, 8, 9, 20].map((failures) => renewDelay(failures))
    assert.deepEqual(delays, [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000, 60000])
  })

  test('T-UI-073 a count under 1 or not a number gets the first delay, and a huge one the last', ({
    assert,
  }) => {
    for (const failures of [0, -3, Number.NaN, 0.4]) {
      assert.equal(renewDelay(failures), 1000, String(failures))
    }
    assert.equal(renewDelay(2.9), 2000)
    assert.equal(renewDelay(Number.POSITIVE_INFINITY), 60_000)
  })
})

test.group('T-UI-073 one connection, opened on first use', () => {
  test('T-UI-073 the first channel makes one stream with a uid, and every channel shares it', ({
    assert,
  }) => {
    const live = harness()
    assert.lengthOf(live.streams, 0, 'nothing is opened before a channel is followed')
    const first = page()
    const second = page()
    live.connection.follow('chat/shops/a', first.handlers)
    live.connection.follow('chat/conversations/b', second.handlers)
    assert.lengthOf(live.streams, 1)
    assert.equal(live.latest().uid, 'uid-1')
    // Nothing is asked of a stream that is not open.
    assert.deepEqual(live.latest().asked, [])
    assert.deepEqual(first.states(), ['connecting'])

    live.latest().events.opened()
    assert.sameMembers(live.latest().asked, ['chat/shops/a', 'chat/conversations/b'])
    for (const channel of live.latest().asked) live.latest().events.subscribed(channel, true)
    assert.deepEqual(first.states(), ['connecting', 'live'])
    assert.deepEqual(second.states(), ['connecting', 'live'])
  })

  test('T-UI-073 a channel followed while the stream is open is asked at once; one followed while it is down waits for the next open', ({
    assert,
  }) => {
    const live = harness()
    live.connection.follow('chat/shops/a', page().handlers)
    openAndSubscribe(live.latest())
    live.connection.follow('chat/conversations/b', page().handlers)
    assert.deepEqual(live.latest().asked, ['chat/shops/a', 'chat/conversations/b'])

    live.latest().events.dropped()
    live.connection.follow('chat/conversations/c', page().handlers)
    assert.notInclude(live.latest().asked, 'chat/conversations/c')
    live.latest().events.opened()
    assert.include(live.latest().asked, 'chat/conversations/c')
  })

  test('T-UI-073 two followers of one channel share its subscription and both hear its signals', ({
    assert,
  }) => {
    const live = harness()
    const first = page()
    const second = page()
    live.connection.follow('chat/shops/a', first.handlers)
    live.connection.follow('chat/shops/a', second.handlers)
    openAndSubscribe(live.latest())
    assert.deepEqual(live.latest().asked, ['chat/shops/a'])
    live.latest().events.signal('chat/shops/a', { type: 'message' })
    assert.deepEqual(first.signals, [{ type: 'message' }])
    assert.deepEqual(second.signals, [{ type: 'message' }])
    // A signal of a channel nobody follows reaches nobody.
    live.latest().events.signal('chat/shops/other', { type: 'message' })
    assert.lengthOf(first.signals, 1)
  })

  test('T-UI-073 releasing the last channel closes the stream, and the next channel makes a new one with a new uid', ({
    assert,
  }) => {
    const live = harness()
    const first = page()
    const second = page()
    const releaseFirst = live.connection.follow('chat/shops/a', first.handlers)
    const releaseSecond = live.connection.follow('chat/conversations/b', second.handlers)
    openAndSubscribe(live.latest())

    releaseFirst()
    assert.deepEqual(live.latest().unsubscribed, ['chat/shops/a'])
    assert.isFalse(live.latest().closed, 'one channel is still followed')
    // The released page hears nothing more.
    live.latest().events.signal('chat/shops/a', { type: 'message' })
    assert.lengthOf(first.signals, 0)

    releaseSecond()
    releaseSecond()
    assert.isTrue(live.streams[0].closed)
    assert.lengthOf(live.streams, 1)

    live.connection.follow('chat/shops/a', page().handlers)
    assert.lengthOf(live.streams, 2)
    assert.equal(live.streams[1].uid, 'uid-2')
    assert.notEqual(live.streams[1].uid, live.streams[0].uid)
    // What the closed stream says late is ignored.
    live.streams[0].events.opened()
    assert.deepEqual(live.streams[1].asked, [])
  })

  test('T-UI-073 releasing the last channel while a new stream is awaited cancels the wait', ({
    assert,
  }) => {
    const live = harness()
    const release = live.connection.follow('chat/shops/a', page().handlers)
    live.latest().events.closed()
    assert.lengthOf(live.pending(), 1)
    release()
    assert.lengthOf(live.pending(), 0)
    assert.lengthOf(live.streams, 1)
    // The next channel starts from the beginning: a stream at once, and the first delay again.
    live.connection.follow('chat/shops/a', page().handlers)
    assert.lengthOf(live.streams, 2)
    live.latest().events.closed()
    assert.equal(live.pending()[0].delay, 1000)
  })
})

test.group('T-UI-073 a reconnect, and a new stream after one that closed', () => {
  test('T-UI-073 after a first open the page is not told to read', ({ assert }) => {
    const live = harness()
    const followed = page()
    live.connection.follow('chat/shops/a', followed.handlers)
    openAndSubscribe(live.latest())
    assert.deepEqual(followed.told, ['state:connecting', 'state:live'])
    assert.equal(followed.reads(), 0)
  })

  test('T-UI-073 a stream that drops and opens again reads once, after the subscribe is answered, on the same stream', ({
    assert,
  }) => {
    const live = harness()
    const followed = page()
    live.connection.follow('chat/shops/a', followed.handlers)
    openAndSubscribe(live.latest())

    live.latest().events.dropped()
    assert.equal(followed.states().at(-1), 'retrying')
    assert.equal(followed.reads(), 0)
    live.latest().events.opened()
    // Open again, but the subscribe is not answered: no read yet, and still retrying.
    assert.equal(followed.reads(), 0)
    assert.equal(followed.states().at(-1), 'retrying')
    assert.deepEqual(live.latest().asked, ['chat/shops/a', 'chat/shops/a'])

    live.latest().events.subscribed('chat/shops/a', true)
    assert.equal(followed.states().at(-1), 'live')
    assert.equal(followed.reads(), 1)
    assert.deepEqual(followed.told.slice(-2), ['state:live', 'read'])
    // The same stream, the same uid, and no wait.
    assert.lengthOf(live.streams, 1)
    assert.lengthOf(live.timers, 0)

    // Another drop and open reads again; an answer without a drop does not.
    live.latest().events.subscribed('chat/shops/a', true)
    assert.equal(followed.reads(), 1)
    live.latest().events.dropped()
    live.latest().events.dropped()
    openAndSubscribe(live.latest())
    assert.equal(followed.reads(), 2)
  })

  test('T-UI-073 a stream that closed is replaced after 1 second by one with a new uid, and the page reads once it is subscribed', ({
    assert,
  }) => {
    const live = harness()
    const followed = page()
    live.connection.follow('chat/shops/a', followed.handlers)
    openAndSubscribe(live.latest())
    const first = live.latest()

    first.events.closed()
    assert.isTrue(first.closed)
    assert.lengthOf(live.pending(), 1)
    assert.equal(live.pending()[0].delay, 1000)
    assert.lengthOf(live.streams, 1, 'no new stream before the wait is over')
    assert.equal(followed.states().at(-1), 'retrying')

    live.elapse()
    assert.lengthOf(live.streams, 2)
    const second = live.latest()
    assert.equal(second.uid, 'uid-2')
    assert.notEqual(second.uid, first.uid, 'a renewal draws a new uid')
    assert.equal(followed.states().at(-1), 'retrying', 'not live until the new stream is open')
    assert.equal(followed.reads(), 0)

    second.events.opened()
    assert.deepEqual(second.asked, ['chat/shops/a'])
    assert.equal(followed.reads(), 0, 'not before the subscribe is answered')
    second.events.subscribed('chat/shops/a', true)
    assert.equal(followed.states().at(-1), 'live')
    assert.equal(followed.reads(), 1)
  })

  test('T-UI-073 a first stream that was refused is replaced, and the page reads when it opens', ({
    assert,
  }) => {
    const live = harness()
    const followed = page()
    live.connection.follow('chat/shops/a', followed.handlers)
    // The server refused `events` before the stream ever opened.
    live.latest().events.closed()
    live.elapse()
    openAndSubscribe(live.latest())
    assert.equal(followed.states().at(-1), 'live')
    assert.equal(followed.reads(), 1)
  })

  test('T-UI-073 the closing of one stream said twice makes one wait, and what the old stream says after is ignored', ({
    assert,
  }) => {
    const live = harness()
    const followed = page()
    live.connection.follow('chat/shops/a', followed.handlers)
    openAndSubscribe(live.latest())
    const first = live.latest()

    // The library's `onReconnectFailed` and the source's own `error` both say it.
    first.events.closed()
    first.events.closed()
    assert.lengthOf(live.timers, 1)
    live.elapse()
    const second = live.latest()
    second.events.opened()

    first.events.opened()
    first.events.dropped()
    first.events.closed()
    first.events.subscribed('chat/shops/a', true)
    first.events.signal('chat/shops/a', { type: 'message' })
    assert.lengthOf(live.timers, 1, 'the old stream cannot ask for another')
    assert.lengthOf(live.streams, 2)
    assert.deepEqual(followed.signals, [])
    assert.equal(followed.states().at(-1), 'retrying', 'the new stream has not been answered yet')
  })

  test('T-UI-073 the waits grow 1, 2, 4, 8, 16, 32 then 60 seconds while streams keep closing, and start again once one opens', ({
    assert,
  }) => {
    const live = harness()
    live.connection.follow('chat/shops/a', page().handlers)
    const seen: number[] = []
    for (let failure = 0; failure < 9; failure += 1) {
      live.latest().events.closed()
      seen.push(live.pending()[0].delay / 1000)
      live.elapse()
    }
    assert.deepEqual(seen, [1, 2, 4, 8, 16, 32, 60, 60, 60])
    // Every renewal drew its own uid.
    assert.equal(new Set(live.streams.map((stream) => stream.uid)).size, live.streams.length)

    // A stream opens: the next failure waits 1 second again.
    openAndSubscribe(live.latest())
    live.latest().events.closed()
    assert.equal(live.pending()[0].delay, 1000)
    live.elapse()
    live.latest().events.closed()
    assert.equal(live.pending()[0].delay, 2000)
  })

  test('T-UI-073 a reconnect that opens resets the wait', ({ assert }) => {
    const live = harness()
    live.connection.follow('chat/shops/a', page().handlers)
    live.latest().events.closed()
    live.elapse()
    live.latest().events.closed()
    assert.equal(live.pending()[0].delay, 2000)
    live.elapse()
    // This stream drops, reconnects on its own and opens: it counts as opened.
    live.latest().events.dropped()
    live.latest().events.opened()
    live.latest().events.closed()
    assert.equal(live.pending()[0].delay, 1000)
  })

  test('T-UI-073 a subscribe answered while the stream is down answers nothing: the read waits for the answer after the next open', ({
    assert,
  }) => {
    const live = harness()
    const followed = page()
    live.connection.follow('chat/shops/a', followed.handlers)
    live.latest().events.opened()
    assert.deepEqual(live.latest().asked, ['chat/shops/a'])

    // The stream drops with the subscribe in flight, and the old answer arrives while it is down.
    live.latest().events.dropped()
    live.latest().events.subscribed('chat/shops/a', true)
    assert.equal(followed.reads(), 0, 'no read for an answer that came during the gap')
    assert.equal(followed.states().at(-1), 'retrying')

    // The next open asks again, and that answer, after the gap, is the one that reads.
    live.latest().events.opened()
    assert.deepEqual(live.latest().asked, ['chat/shops/a', 'chat/shops/a'])
    assert.equal(followed.reads(), 0)
    live.latest().events.subscribed('chat/shops/a', true)
    assert.equal(followed.states().at(-1), 'live')
    assert.equal(followed.reads(), 1)
  })
})

test.group('T-UI-073 a refused subscribe', () => {
  test('T-UI-073 leaves the channel failed, without a wait or a read, and the next open asks again', ({
    assert,
  }) => {
    const live = harness()
    const refused = page()
    const accepted = page()
    live.connection.follow('chat/shops/a', refused.handlers)
    live.connection.follow('chat/conversations/b', accepted.handlers)
    live.latest().events.opened()
    live.latest().events.subscribed('chat/shops/a', false)
    live.latest().events.subscribed('chat/conversations/b', true)
    assert.equal(refused.states().at(-1), 'failed')
    assert.equal(accepted.states().at(-1), 'live')
    assert.lengthOf(live.timers, 0, 'a refused channel does not renew the stream')
    assert.equal(refused.reads(), 0)

    // After a gap the channel is asked again and, answered, the page reads.
    live.latest().events.dropped()
    live.latest().events.opened()
    assert.equal(live.latest().asked.filter((channel) => channel === 'chat/shops/a').length, 2)
    live.latest().events.subscribed('chat/shops/a', true)
    assert.equal(refused.states().at(-1), 'live')
    assert.equal(refused.reads(), 1)
  })

  test('T-UI-073 after a gap, a subscribe that is refused again leaves the channel failed and the page reads', ({
    assert,
  }) => {
    const live = harness()
    const followed = page()
    live.connection.follow('chat/shops/a', followed.handlers)
    openAndSubscribe(live.latest())
    live.latest().events.dropped()
    live.latest().events.opened()
    live.latest().events.subscribed('chat/shops/a', false)
    assert.equal(followed.states().at(-1), 'failed')
    assert.equal(followed.reads(), 1)
  })
})
