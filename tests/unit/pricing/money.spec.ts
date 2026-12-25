import { test } from '@japa/runner'
import { amountOfUnits, mulDivHalfUp } from '#modules/pricing/queries'

/*
 * The rounding rules of docs/04 §18.2 and the cumulative rule of docs/05 §3.2.
 *
 * - T-ORD-008: what is taken off a line in steps adds up to the line exactly, whatever the steps.
 */
test.group('Money: rounding and partial quantities', () => {
  test('T-ORD-008 a × b / c is rounded half up, exactly, far beyond what a × b holds as a number', ({
    assert,
  }) => {
    assert.deepEqual(
      [
        [5, 1, 2],
        [4, 1, 3],
        [5, 1, 3],
        [0, 7, 3],
        [129950, 1250, 10000],
      ].map(([a, b, c]) => mulDivHalfUp(a, b, c)),
      [3, 1, 2, 0, 16244]
    )
    assert.equal(mulDivHalfUp(9_007_199_254_740_991, 3, 3), 9_007_199_254_740_991)
    for (const [a, b, c] of [
      [-1, 1, 2],
      [1, -1, 2],
      [1, 1, 0],
    ]) {
      assert.throws(() => mulDivHalfUp(a, b, c), /no rounding/)
    }
  })

  test('T-ORD-008 units taken off a line in any steps add up to the line', ({ assert }) => {
    for (const lineTotalMinor of [0, 1, 99, 100, 33333, 389_850, 1_000_000_007]) {
      for (const quantity of [1, 2, 3, 7, 10]) {
        const line = { lineTotalMinor, quantity }
        let before = 0
        let sum = 0
        for (let units = 1; units <= quantity; units++) {
          const amount = amountOfUnits(line, units)
          assert.isAtLeast(amount, before, 'one unit more is never worth less')
          sum += amount - before
          before = amount
        }
        assert.equal(sum, lineTotalMinor)
        assert.equal(amountOfUnits(line, 0), 0)
      }
    }
    assert.throws(() => amountOfUnits({ lineTotalMinor: 100, quantity: 2 }, 3), /3 of 2 units/)
    assert.throws(() => amountOfUnits({ lineTotalMinor: 100, quantity: 2 }, -1), /-1 of 2 units/)
  })
})
