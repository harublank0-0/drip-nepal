import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import {
  LIVE_STREAM_LIMITS,
  liveDraining,
  liveStreamOpener,
  liveStreamTotals,
  markLiveDraining,
  reserveLiveStream,
  resetLiveStreams,
  setLiveStreamTimers,
} from '#modules/platform/live_streams'
import { captureLogs } from '#tests/support/logs'
import { FakeResponse, fakeTimers } from '#tests/support/stream_fakes'

/*
 * T-OPS-028, the open-stream registry (`reserveLiveStream`, ADR-0021, docs/07 §4.8 "Open
 * streams"), on a fake response and fake timers, so the 30 minutes of a stream's age and the 5 of
 * the count pass in no time:
 * - 20 reservations for one opener pass and the 21st is `opener_cap`; 100 for one client network,
 *   from several openers, pass and the 101st is `network_cap`; a refusal records nothing; once a
 *   reserved response emits `close`, its place is free and its `uid` is no longer held;
 * - a held `uid` is `uid_held` whoever asks, and the stream that holds it keeps its opener;
 * - a stream's `end()` is called no sooner than 30 minutes after it opened and no later than 35,
 *   and not after the stream has closed (its timer is cleared);
 * - a `live.streams` line, with `open`, `openers` and `networks` and nothing else, is written
 *   every 5 minutes while a stream is open, and none while none is: the interval starts with the
 *   first stream and stops with the last;
 * - both timers are `unref()`ed, so the registry never keeps the process from stopping;
 * - a response that has closed already is not recorded, and a `close` from before a reset does not
 *   release the stream that holds the `uid` now.
 * The fake clock is the registry's own seam (`setLiveStreamTimers`): the timers of
 * `node:test`'s `mock.timers` would replace the runner's too. The route's use of the registry is
 * tested over HTTP in tests/functional/platform/live_streams.spec.ts.
 */

const MINUTE = 60_000
const NETWORK = '198.51.100.7'
const OTHER_NETWORK = '198.51.100.8'

const uid = () => randomUUID()

function reserve(
  options: { opener?: string; network?: string; uid?: string; response?: FakeResponse } = {}
) {
  const response = options.response ?? new FakeResponse()
  const streamUid = options.uid ?? uid()
  const refusal = reserveLiveStream({
    uid: streamUid,
    opener: options.opener ?? 'user:a',
    network: options.network ?? NETWORK,
    response: response.response,
  })
  return { refusal, response, uid: streamUid }
}

test.group('T-OPS-028 the open-stream registry', (group) => {
  let clock: ReturnType<typeof fakeTimers>

  group.each.setup(() => {
    clock = fakeTimers()
    resetLiveStreams()
    setLiveStreamTimers(clock.timers)
    return () => {
      resetLiveStreams()
      setLiveStreamTimers(null)
    }
  })

  test('T-OPS-028 the limits are the values of docs/07 §4.8', ({ assert }) => {
    assert.deepEqual(LIVE_STREAM_LIMITS, {
      perOpener: 20,
      perNetwork: 100,
      maxAgeMs: 30 * MINUTE,
      maxAgeSpreadMs: 5 * MINUTE,
      countEveryMs: 5 * MINUTE,
    })
  })

  test('T-OPS-028 20 reservations for one opener pass and the 21st is opener_cap, which records nothing', ({
    assert,
  }) => {
    for (let n = 1; n <= LIVE_STREAM_LIMITS.perOpener; n++) {
      assert.isNull(reserve().refusal, `reservation ${n}`)
    }
    assert.deepEqual(liveStreamTotals(), { open: 20, openers: 1, networks: 1 })

    const refused = reserve()
    assert.equal(refused.refusal, 'opener_cap')
    assert.isNull(liveStreamOpener(refused.uid), 'the refused uid is not held')
    assert.deepEqual(liveStreamTotals(), { open: 20, openers: 1, networks: 1 })
    assert.equal(clock.pendingTimeouts(), 20, 'no age timer for the refused stream')

    // Another opener, on the same network, is not stopped by the first one's cap.
    assert.isNull(reserve({ opener: 'user:b' }).refusal)
  })

  test('T-OPS-028 100 reservations for one network, from several openers, pass and the 101st is network_cap', ({
    assert,
  }) => {
    // Five openers at 20 each: the network is full while no opener is over its own cap.
    for (let opener = 1; opener <= 5; opener++) {
      for (let n = 1; n <= LIVE_STREAM_LIMITS.perOpener; n++) {
        assert.isNull(
          reserve({ opener: `user:${opener}` }).refusal,
          `opener ${opener}, stream ${n}`
        )
      }
    }
    assert.deepEqual(liveStreamTotals(), { open: 100, openers: 5, networks: 1 })

    const refused = reserve({ opener: 'user:6' })
    assert.equal(refused.refusal, 'network_cap')
    assert.isNull(liveStreamOpener(refused.uid))
    assert.deepEqual(liveStreamTotals(), { open: 100, openers: 5, networks: 1 })

    // Another network is its own count, whoever the opener is.
    assert.isNull(reserve({ opener: 'user:6', network: OTHER_NETWORK }).refusal)
    assert.isNull(reserve({ opener: 'user:7', network: OTHER_NETWORK }).refusal)
  })

  test('T-OPS-028 the opener cap is named before the network cap when both are full', ({
    assert,
  }) => {
    for (let n = 1; n <= LIVE_STREAM_LIMITS.perOpener; n++) reserve({ opener: 'user:a' })
    for (let opener = 1; opener <= 4; opener++) {
      for (let n = 1; n <= LIVE_STREAM_LIMITS.perOpener; n++) reserve({ opener: `user:${opener}` })
    }
    assert.equal(liveStreamTotals().open, 100)
    assert.equal(reserve({ opener: 'user:a' }).refusal, 'opener_cap')
  })

  test('T-OPS-028 after a reserved response emits close its place is free and its uid is no longer held', ({
    assert,
  }) => {
    const held = Array.from({ length: LIVE_STREAM_LIMITS.perOpener }, () => reserve())
    assert.equal(reserve().refusal, 'opener_cap')
    assert.equal(liveStreamOpener(held[3].uid), 'user:a')

    held[3].response.close()
    assert.isNull(liveStreamOpener(held[3].uid), 'the uid is no longer held')
    assert.equal(liveStreamTotals().open, 19)
    assert.isNull(reserve().refusal, 'the place is free')
    assert.equal(reserve().refusal, 'opener_cap', 'and is one place')

    // The same uid opens again once its stream has closed.
    assert.isNull(reserve({ uid: held[3].uid, opener: 'user:b' }).refusal)
    assert.equal(liveStreamOpener(held[3].uid), 'user:b')
  })

  test('T-OPS-028 a network or an opener with no stream left is forgotten, so the totals count only the ones that hold one', ({
    assert,
  }) => {
    const a = reserve({ opener: 'user:a', network: NETWORK })
    const b = reserve({ opener: 'user:b', network: OTHER_NETWORK })
    assert.deepEqual(liveStreamTotals(), { open: 2, openers: 2, networks: 2 })
    a.response.close()
    assert.deepEqual(liveStreamTotals(), { open: 1, openers: 1, networks: 1 })
    b.response.close()
    assert.deepEqual(liveStreamTotals(), { open: 0, openers: 0, networks: 0 })
  })

  test('T-OPS-028 a second reservation of a held uid is uid_held, whoever the opener is', ({
    assert,
  }) => {
    const first = reserve({ opener: 'user:a', network: NETWORK })
    assert.isNull(first.refusal)

    assert.equal(
      reserve({ uid: first.uid, opener: 'user:a', network: NETWORK }).refusal,
      'uid_held'
    )
    assert.equal(
      reserve({ uid: first.uid, opener: 'user:b', network: OTHER_NETWORK }).refusal,
      'uid_held'
    )
    // The stream that holds the uid is still its opener's, and the refusals recorded nothing.
    assert.equal(liveStreamOpener(first.uid), 'user:a')
    assert.deepEqual(liveStreamTotals(), { open: 1, openers: 1, networks: 1 })
    assert.equal(clock.pendingTimeouts(), 1)
  })

  test('T-OPS-028 a uid held is refused before a cap is looked at', ({ assert }) => {
    const held = reserve()
    for (let n = 1; n < LIVE_STREAM_LIMITS.perOpener; n++) reserve()
    assert.equal(reserve({ uid: held.uid }).refusal, 'uid_held')
  })

  test('T-OPS-028 a stream is ended no sooner than 30 minutes after it opened, and no later than 35', ({
    assert,
  }) => {
    // The dice at their lowest and highest, so the two ends of the 30 to 35 minutes are checked.
    clock.setRandom(0)
    const soonest = reserve()
    clock.setRandom(0.999_999_999)
    const latest = reserve()
    const [soonestDelay, latestDelay] = clock.timeoutDelays
    assert.equal(soonestDelay, 30 * MINUTE)
    assert.isAtLeast(latestDelay, 30 * MINUTE)
    assert.isAtMost(latestDelay, 35 * MINUTE)
    assert.isAbove(latestDelay, soonestDelay, 'the spread is used')

    clock.tick(30 * MINUTE - 1)
    assert.equal(soonest.response.ended, 0, 'not at 30 minutes less a millisecond')
    clock.tick(1)
    assert.equal(soonest.response.ended, 1, 'at 30 minutes')
    assert.equal(latest.response.ended, 0, 'the other one is later')
    clock.tick(5 * MINUTE)
    assert.equal(latest.response.ended, 1, 'by 35 minutes')
    assert.equal(soonest.response.ended, 1, 'each is ended once')
  })

  test('T-OPS-028 any die gives a delay of 30 to 35 minutes', ({ assert }) => {
    for (const value of [0, 0.25, 0.5, 0.75, 0.999_999_999_999]) {
      clock.setRandom(value)
      reserve()
    }
    for (const delay of clock.timeoutDelays) {
      assert.isAtLeast(delay, 30 * MINUTE)
      assert.isAtMost(delay, 35 * MINUTE)
    }
  })

  test('T-OPS-028 a stream that closed first is not ended at its age', ({ assert }) => {
    const stream = reserve()
    assert.equal(clock.pendingTimeouts(), 1)
    stream.response.close()
    assert.equal(clock.pendingTimeouts(), 0, 'the age timer is cleared with the stream')
    clock.tick(40 * MINUTE)
    assert.equal(stream.response.ended, 0)
  })

  test('T-OPS-028 a live.streams line with open, openers and networks every 5 minutes while a stream is open, and none while none is', async ({
    assert,
  }) => {
    const lines = await captureLogs(async (seen) => {
      // Nothing is open: no interval, so no line however long the clock runs.
      assert.equal(clock.pendingIntervals(), 0)
      clock.tick(20 * MINUTE)
      assert.lengthOf(
        seen.filter((line) => line.fields.event === 'live.streams'),
        0
      )

      const first = reserve({ opener: 'user:a', network: NETWORK })
      assert.equal(clock.pendingIntervals(), 1, 'the first stream starts the interval')
      assert.deepEqual(clock.intervalPeriods, [5 * MINUTE])
      clock.tick(5 * MINUTE - 1)
      assert.lengthOf(
        seen.filter((line) => line.fields.event === 'live.streams'),
        0,
        'not before 5 minutes'
      )
      clock.tick(1)
      assert.lengthOf(
        seen.filter((line) => line.fields.event === 'live.streams'),
        1
      )

      // A second stream, of another opener on another network, changes the numbers of the next line.
      const second = reserve({ opener: 'user:b', network: OTHER_NETWORK })
      assert.equal(clock.pendingIntervals(), 1, 'one interval for all the streams')
      clock.tick(5 * MINUTE)

      // The last stream to close stops the interval.
      first.response.close()
      assert.equal(clock.pendingIntervals(), 1, 'one stream is still open')
      second.response.close()
      assert.equal(clock.pendingIntervals(), 0, 'the last stream stops the interval')
      clock.tick(20 * MINUTE)
    })

    const counts = lines.filter((line) => line.fields.event === 'live.streams')
    assert.lengthOf(counts, 2, 'one line for each 5 minutes with a stream open, and none after')
    assert.deepEqual(
      counts.map((line) => line.fields),
      [
        { event: 'live.streams', open: 1, openers: 1, networks: 1 },
        { event: 'live.streams', open: 2, openers: 2, networks: 2 },
      ]
    )
    assert.deepEqual(
      counts.map((line) => line.level),
      ['info', 'info']
    )
  })

  test('T-OPS-028 an interval starts again with the next stream after the last one closed', ({
    assert,
  }) => {
    reserve().response.close()
    assert.equal(clock.pendingIntervals(), 0)
    reserve()
    assert.equal(clock.pendingIntervals(), 1)
    assert.deepEqual(clock.intervalPeriods, [5 * MINUTE, 5 * MINUTE])
  })

  test('T-OPS-028 the count line holds no uid, opener or network', async ({ assert }) => {
    const stream = reserve({ opener: 'user:secret-opener', network: '203.0.113.99' })
    const lines = await captureLogs(async () => {
      clock.tick(5 * MINUTE)
      await Promise.resolve()
    })
    const logged = JSON.stringify(lines.filter((line) => line.fields.event === 'live.streams'))
    assert.include(logged, 'live.streams')
    for (const secret of [stream.uid, 'secret-opener', '203.0.113.99']) {
      assert.notInclude(logged, secret)
    }
  })

  test('T-OPS-028 both timers are unref()ed, so a registry timer never keeps the process alive', ({
    assert,
  }) => {
    reserve()
    reserve()
    // Two age timers and one interval, each unref()ed once.
    assert.equal(clock.made(), 3)
    assert.equal(clock.unreffed(), 3)
  })

  test('T-OPS-028 a response that has closed already is not recorded', ({ assert }) => {
    const response = new FakeResponse()
    response.close()
    const stream = reserve({ response })
    assert.isNull(stream.refusal)
    assert.isNull(liveStreamOpener(stream.uid), 'nothing would ever release it')
    assert.deepEqual(liveStreamTotals(), { open: 0, openers: 0, networks: 0 })
    assert.equal(clock.made(), 0, 'and no timer is set for it')
  })

  test('T-OPS-028 a close that comes after a reset does not release the stream that holds the uid now', ({
    assert,
  }) => {
    const old = reserve()
    resetLiveStreams()
    assert.deepEqual(liveStreamTotals(), { open: 0, openers: 0, networks: 0 })
    assert.equal(clock.pendingTimeouts(), 0, 'a reset clears the timers')
    assert.equal(clock.pendingIntervals(), 0)

    const current = reserve({ uid: old.uid, opener: 'user:b' })
    assert.isNull(current.refusal)
    old.response.close()
    assert.equal(liveStreamOpener(old.uid), 'user:b', 'the old response closing changes nothing')
    assert.deepEqual(liveStreamTotals(), { open: 1, openers: 1, networks: 1 })
    current.response.close()
    assert.isNull(liveStreamOpener(old.uid))
  })

  test('T-OPS-028 the draining mark is set by markLiveDraining and cleared by a reset', ({
    assert,
  }) => {
    assert.isFalse(liveDraining())
    markLiveDraining()
    assert.isTrue(liveDraining())
    markLiveDraining()
    assert.isTrue(liveDraining(), 'marking twice changes nothing')
    resetLiveStreams()
    assert.isFalse(liveDraining())
  })
})
