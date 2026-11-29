import { test } from '@japa/runner'
import { mapBounded } from '#modules/checkout/domain/bounded'

/*
 * T-CHK-013: the bounded fan-out of the quote's delivery fees (R1-S part 4e),
 * on plain promises: at most `limit` runs in flight, the results in the order
 * of the items whatever order they finish in, and the first failure stops
 * more items from starting.
 */

const wait = (milliseconds: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, milliseconds)
  })

test.group('T-CHK-013 the bounded fan-out of delivery fees', () => {
  test('T-CHK-013 the results keep the order of the items, though the later ones finish first', async ({
    assert,
  }) => {
    const items = [1, 2, 3, 4, 5, 6, 7]
    const results = await mapBounded(items, 4, async (item, index) => {
      await wait((items.length - index) * 3)
      return item * 10
    })
    assert.deepEqual(results, [10, 20, 30, 40, 50, 60, 70])
  })

  test('T-CHK-013 no more than the limit are in flight at once, and every item runs', async ({
    assert,
  }) => {
    let running = 0
    let highest = 0
    let ran = 0
    const items = Array.from({ length: 11 }, (_, index) => index)
    const results = await mapBounded(items, 4, async (item) => {
      running++
      highest = Math.max(highest, running)
      await wait(5)
      running--
      ran++
      return item
    })
    assert.equal(highest, 4)
    assert.equal(ran, 11)
    assert.deepEqual(results, items)
  })

  test('T-CHK-013 fewer items than the limit, none, and a limit below 1 run as one at a time', async ({
    assert,
  }) => {
    assert.deepEqual(await mapBounded([], 4, async () => 1), [])
    assert.deepEqual(await mapBounded(['a', 'b'], 4, async (item) => item.toUpperCase()), [
      'A',
      'B',
    ])
    let running = 0
    let highest = 0
    const run = async (item: number) => {
      running++
      highest = Math.max(highest, running)
      await wait(2)
      running--
      return item
    }
    assert.deepEqual(await mapBounded([1, 2, 3], 0, run), [1, 2, 3])
    assert.equal(highest, 1)
  })

  test('T-CHK-013 the first failure is thrown and no item starts after it', async ({ assert }) => {
    const started: number[] = []
    const error = await mapBounded([0, 1, 2, 3, 4, 5], 1, async (item) => {
      started.push(item)
      if (item === 2) throw new Error('courier down')
      return item
    }).then(
      () => null,
      (reason: unknown) => reason
    )
    assert.instanceOf(error, Error)
    assert.equal((error as Error).message, 'courier down')
    assert.deepEqual(started, [0, 1, 2])
  })
})
