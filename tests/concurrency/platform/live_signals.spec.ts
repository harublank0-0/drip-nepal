import { randomUUID } from 'node:crypto'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { test } from '@japa/runner'
import transmit from '@adonisjs/transmit/services/main'
import { InvariantViolation } from '#exceptions/programming_errors'
import { assertLiveSignal, broadcastAfterCommit, type LiveSignal } from '#modules/platform/live'
import { withTx } from '#modules/platform/tx'

/*
 * T-SHOP-012, the live signal (ADR-0021 (proposed), docs/07 §4.5; 01
 * FR-SHOP-015): `broadcastAfterCommit` tells the channel once, after the
 * transaction has committed, and never when it rolls back; a signal that
 * could carry text is refused at once, as a bug of the caller
 * (`InvariantViolation`), with nothing broadcast. The test is in the
 * concurrency suite because it needs real commits: a functional test runs in a
 * global transaction that is rolled back, where `withTx` opens a savepoint and
 * an after-commit hook would not behave as it does in production (docs/10 §3.3).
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

  test('T-SHOP-012 the refusal names the member and never the value', ({ assert }) => {
    assert.throws(() => assertLiveSignal({ body: 'a message from a customer' }), /"body"/)
    try {
      assertLiveSignal({ body: 'a message from a customer' })
    } catch (error) {
      assert.notInclude((error as Error).message, 'customer')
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
