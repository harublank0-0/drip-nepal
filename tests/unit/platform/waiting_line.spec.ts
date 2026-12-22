import { test } from '@japa/runner'
import { setTimeout as sleep } from 'node:timers/promises'
import { WaitingLine } from '#modules/platform/waiting_line'

/*
 * T-SEC-024, the line itself (docs/07 TM-24; app/modules/platform/waiting_line.ts): how many are
 * inside, in what order the next ones enter, who is turned away, and that no place is lost.
 */

// The order in which the callers enter, as they enter.
function visitors(line: WaitingLine) {
  const entered: string[] = []
  const come = async (name: string) => {
    const leave = await line.enter()
    if (leave) entered.push(name)
    return leave
  }
  return { entered, come }
}

test.group('T-SEC-024 the waiting line', () => {
  test('no more than its places are inside, and the next enters when one leaves', async ({
    assert,
  }) => {
    const line = new WaitingLine({ places: 2, waitMs: 60_000 })
    const { entered, come } = visitors(line)
    const first = await come('a')
    await come('b')
    const later = [come('c'), come('d')]
    await sleep(5)
    assert.deepEqual(entered, ['a', 'b'])
    assert.deepEqual([line.inside, line.waiting], [2, 2])

    first!()
    const third = await later[0]
    assert.deepEqual(entered, ['a', 'b', 'c'])
    assert.deepEqual([line.inside, line.waiting], [2, 1])
    third!()
    await later[1]
    assert.deepEqual(entered, ['a', 'b', 'c', 'd'])
  })

  test('a place given back goes to the one who waits, not to a newcomer', async ({ assert }) => {
    const line = new WaitingLine({ places: 1, waitMs: 60_000 })
    const { entered, come } = visitors(line)
    const leave = await come('inside')
    const waiting = come('waiting')
    leave!()
    // Asked in the same turn as the place was given back.
    const newcomer = come('newcomer')
    ;(await waiting)!()
    await newcomer
    assert.deepEqual(entered, ['inside', 'waiting', 'newcomer'])
  })

  test('one that has waited long enough is turned away and leaves the line', async ({ assert }) => {
    const line = new WaitingLine({ places: 1, waitMs: 20 })
    const leave = await line.enter()
    assert.isNull(await line.enter())
    assert.deepEqual([line.inside, line.waiting], [1, 0])
    // The place given back is free: it is not handed to the one who has gone.
    leave!()
    assert.equal(line.inside, 0)
    assert.isNotNull(await line.enter())
  })

  test('giving a place back twice frees one place', async ({ assert }) => {
    const line = new WaitingLine({ places: 2, waitMs: 5 })
    const leave = await line.enter()
    await line.enter()
    leave!()
    leave!()
    assert.equal(line.inside, 1)
    assert.isNotNull(await line.enter())
    assert.isNull(await line.enter())
  })

  test('a crowd is served whole and leaves the line empty', async ({ assert }) => {
    const line = new WaitingLine({ places: 4, waitMs: 60_000 })
    let most = 0
    const served = await Promise.all(
      Array.from({ length: 200 }, async () => {
        const leave = await line.enter()
        most = Math.max(most, line.inside)
        await sleep(1)
        leave!()
        return true
      })
    )
    assert.lengthOf(served, 200)
    assert.equal(most, 4)
    assert.deepEqual([line.inside, line.waiting], [0, 0])
  })
})
