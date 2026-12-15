import { randomUUID } from 'node:crypto'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { test } from '@japa/runner'
import transmit from '@adonisjs/transmit/services/main'
import { InvariantViolation } from '#exceptions/programming_errors'
import { assertLiveSignal, broadcastAfterCommit, type LiveSignal } from '#modules/platform/live'
import { isSavepoint, withSavepoint, withTx } from '#modules/platform/tx'
import { captureLogs } from '#tests/support/logs'

/*
 * T-SHOP-012, the live signal (ADR-0021, docs/07 §4.5; 01 FR-SHOP-015):
 * `broadcastAfterCommit` tells the channel once, after the transaction has
 * committed, and never when it rolls back; a broadcast that throws is logged
 * as `live.broadcast_failed`, with the error's class and never the channel or
 * the payload, and the transaction's later signals are still sent; a signal
 * that could carry text, in a key or in a value, is refused at once, as a bug
 * of the caller (`InvariantViolation`), with nothing broadcast and a message
 * that quotes neither; a savepoint client is refused too, since Lucid runs its
 * `after('commit')` hooks when the savepoint is released, before the outer
 * commit. The test is in the concurrency suite because it needs real commits:
 * a functional test runs in a global transaction that is rolled back, where
 * `withTx` opens a savepoint and an after-commit hook would not behave as it
 * does in production (docs/10 §3.3).
 * Broadcasts are read with `transmit.on('broadcast')`, which the library emits
 * a turn later, so each check waits one turn of the event loop first.
 */

type Broadcast = { channel: string; payload: unknown }

// What Transmit broadcast on `channel` from now on; call `stop` in a `finally`.
function listen(channel: string) {
  const seen: Broadcast[] = []
  const stop = transmit.on('broadcast', (message) => {
    if (message.channel === channel) seen.push(message)
  })
  return { seen, stop }
}

const inboxChannel = () => `chat/shops/${randomUUID()}`

test.group('T-SHOP-012 signals after commit', () => {
  test('T-SHOP-012 a signal is broadcast once, after commit', async ({ assert }) => {
    const channel = inboxChannel()
    const signal = { type: 'message', conversation_id: randomUUID() }
    const { seen, stop } = listen(channel)
    try {
      await withTx(async (trx) => {
        broadcastAfterCommit(trx, channel, signal)
        await nextTurn()
        assert.deepEqual(seen, [], 'nothing is broadcast before the commit')
      })
      await nextTurn()
      assert.deepEqual(seen, [{ channel, payload: signal }])
      await nextTurn()
      assert.lengthOf(seen, 1, 'and only once')
    } finally {
      stop()
    }
  })

  test('T-SHOP-012 a rolled-back transaction broadcasts nothing', async ({ assert }) => {
    const channel = inboxChannel()
    const { seen, stop } = listen(channel)
    try {
      await assert.rejects(
        () =>
          withTx(async (trx) => {
            broadcastAfterCommit(trx, channel, { type: 'message', conversation_id: randomUUID() })
            throw new Error('the change did not happen')
          }),
        'the change did not happen'
      )
      await nextTurn()
      assert.deepEqual(seen, [])
    } finally {
      stop()
    }
  })

  test('T-SHOP-012 a later change to the signal object does not change what is broadcast', async ({
    assert,
  }) => {
    const channel = inboxChannel()
    const conversationId = randomUUID()
    const signal: Record<string, string> = { type: 'message', conversation_id: conversationId }
    const { seen, stop } = listen(channel)
    try {
      await withTx(async (trx) => {
        broadcastAfterCommit(trx, channel, signal)
        // A later change, to text, would otherwise reach the stream.
        signal.conversation_id = 'text of a message'
      })
      await nextTurn()
      assert.deepEqual(seen, [
        { channel, payload: { type: 'message', conversation_id: conversationId } },
      ])
    } finally {
      stop()
    }
  })

  test('T-SHOP-012 a broadcast that throws is logged without its channel, and the next signal is still sent', async ({
    assert,
  }) => {
    const firstShopId = randomUUID()
    const secondShopId = randomUUID()
    const first = {
      channel: `chat/shops/${firstShopId}`,
      payload: { type: 'message', conversation_id: randomUUID() },
    }
    const second = {
      channel: `chat/shops/${secondShopId}`,
      payload: { type: 'read', conversation_id: randomUUID() },
    }
    const attempts: Broadcast[] = []
    const own = Object.hasOwn(transmit, 'broadcast')
    const original = transmit.broadcast
    // The first broadcast throws, with its channel in the error's message, which no log line may carry.
    transmit.broadcast = ((channel: string, payload: unknown) => {
      attempts.push({ channel, payload })
      if (attempts.length === 1) throw new TypeError(`cannot write to ${channel}`)
    }) as typeof transmit.broadcast
    try {
      const lines = await captureLogs(async () => {
        await withTx(async (trx) => {
          broadcastAfterCommit(trx, first.channel, first.payload)
          broadcastAfterCommit(trx, second.channel, second.payload)
        })
      })
      // Lucid skips the hooks after one that throws, so this fails if the first hook throws.
      assert.deepEqual(attempts, [first, second], 'the second signal is still sent')
      const failures = lines.filter((line) => line.fields.event === 'live.broadcast_failed')
      assert.lengthOf(failures, 1, 'one line for the one failure')
      assert.equal(failures[0].level, 'error')
      assert.deepEqual(failures[0].fields, {
        event: 'live.broadcast_failed',
        error_class: 'TypeError',
      })
      // No line holds a channel (its shop ID) or a payload (its conversation ID).
      const logged = JSON.stringify(lines)
      for (const id of [
        firstShopId,
        secondShopId,
        first.payload.conversation_id,
        second.payload.conversation_id,
      ]) {
        assert.notInclude(logged, id)
      }
    } finally {
      if (own) transmit.broadcast = original
      else Reflect.deleteProperty(transmit, 'broadcast')
    }
  })

  const COULD_CARRY_TEXT: { label: string; signal: unknown }[] = [
    { label: 'a word with a space', signal: { type: 'hello world' } },
    { label: 'a value of 65 characters', signal: { id: 'x'.repeat(65) } },
    { label: 'a number', signal: { n: 12 } },
    { label: 'a nested object', signal: { o: { a: 'b' } } },
    { label: 'no members', signal: {} },
    { label: 'nine members', signal: Object.fromEntries(Array.from('abcdefghi', (k) => [k, 'v'])) },
    { label: 'an empty value', signal: { id: '' } },
    { label: 'a line break', signal: { id: 'a\nb' } },
    { label: 'a non-ASCII letter', signal: { id: 'café' } },
    { label: 'an array', signal: ['a'] },
    { label: 'a date', signal: new Date() },
    { label: 'null', signal: null },
    { label: 'a string', signal: 'text' },
  ]

  test('T-SHOP-012 a signal that could carry text is refused: {label}')
    .with(COULD_CARRY_TEXT)
    .run(async ({ assert }, { signal }) => {
      const channel = inboxChannel()
      const { seen, stop } = listen(channel)
      try {
        // The transaction still commits, so a signal queued before the refusal would be sent.
        await withTx(async (trx) => {
          assert.throws(
            () => broadcastAfterCommit(trx, channel, signal as LiveSignal),
            InvariantViolation
          )
        })
        await nextTurn()
        assert.deepEqual(seen, [])
      } finally {
        stop()
      }
    })

  test('T-SHOP-012 the refusal gives the rule and the position of the member, never a value', ({
    assert,
  }) => {
    const refusal = (signal: unknown) => {
      try {
        assertLiveSignal(signal)
      } catch (error) {
        return (error as Error).message
      }
      return assert.fail('the signal was accepted')
    }
    const message = refusal({ body: 'a message from a customer' })
    assert.match(message, /^Member 1 of a live signal has a value that is not an ID-shaped string$/)
    assert.notInclude(message, 'customer')
    assert.notInclude(message, 'body')
    // The position is the member's own, the second here.
    assert.match(
      refusal({ conversation_id: 'ok', body: 'a message from a customer' }),
      /^Member 2 of a live signal has a value/
    )
  })

  const KEYS_THAT_COULD_CARRY_TEXT: { label: string; key: string }[] = [
    { label: 'a key with a space', key: 'hello world' },
    { label: 'a key of 65 characters', key: 'x'.repeat(65) },
    { label: 'a non-ASCII key', key: 'é' },
    { label: 'an empty key', key: '' },
    { label: 'a key with a line break', key: 'a\nb' },
  ]

  test(
    'T-SHOP-012 a signal with {label} is refused, nothing is broadcast, and the message quotes neither key nor value'
  )
    .with(KEYS_THAT_COULD_CARRY_TEXT)
    .run(async ({ assert }, { key }) => {
      const channel = inboxChannel()
      const value = 'v4lue-of-the-member'
      const { seen, stop } = listen(channel)
      try {
        // The transaction still commits, so a signal queued before the refusal would be sent.
        await withTx(async (trx) => {
          let message = ''
          try {
            broadcastAfterCommit(trx, channel, { ok: 'fine', [key]: value })
          } catch (error) {
            assert.instanceOf(error, InvariantViolation)
            message = (error as Error).message
          }
          assert.match(message, /^Member 2 of a live signal has a key that is not an ID-shaped/)
          if (key !== '') assert.notInclude(message, key)
          assert.notInclude(message, value)
        })
        await nextTurn()
        assert.deepEqual(seen, [])
      } finally {
        stop()
      }
    })

  test('T-SHOP-012 a savepoint client is refused, and nothing is broadcast', async ({ assert }) => {
    const channel = inboxChannel()
    const { seen, stop } = listen(channel)
    try {
      await withTx(async (trx) => {
        assert.isFalse(isSavepoint(trx), 'the withTx client is not a savepoint')
        await withSavepoint(trx, async (savepoint) => {
          assert.isTrue(isSavepoint(savepoint))
          assert.throws(
            () =>
              broadcastAfterCommit(savepoint, channel, {
                type: 'message',
                conversation_id: randomUUID(),
              }),
            InvariantViolation,
            'broadcastAfterCommit needs the withTx client, not a savepoint'
          )
        })
      })
      await nextTurn()
      assert.deepEqual(seen, [])
    } finally {
      stop()
    }
  })

  test('T-SHOP-012 IDs and words of up to 64 characters, in up to 8 members, are accepted', ({
    assert,
  }) => {
    const signals: unknown[] = [
      { type: 'message', conversation_id: randomUUID() },
      { id: 'x'.repeat(64) },
      { a_b: 'A-z_0-9' },
      Object.fromEntries(Array.from('abcdefgh', (k) => [k, 'v'])),
      Object.assign(Object.create(null) as object, { a: 'b' }),
    ]
    for (const signal of signals) assert.doesNotThrow(() => assertLiveSignal(signal))
  })
})
