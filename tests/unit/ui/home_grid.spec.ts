import { test } from '@japa/runner'
import { homeCardPlacement } from '#shared/ui/home_grid'

/*
 * T-UI-051 (the unit part, the home grid; docs/08 §6.2, §10.4): of the eight
 * cards the home page shows, only the first has a high-priority photo (the
 * LCP element, one per page), the first four load eagerly and the rest
 * lazily, and from the seventh on a card is hidden while the grid has three
 * columns, so no row is short at two, three or four columns.
 */
test('T-UI-051 one high-priority photo, four eager, the rest lazy', ({ assert }) => {
  const cards = Array.from({ length: 8 }, (_, index) => homeCardPlacement(index))
  assert.deepEqual(
    cards.map((card) => card.priority),
    [true, false, false, false, false, false, false, false]
  )
  assert.deepEqual(
    cards.map((card) => card.eager),
    [true, true, true, true, false, false, false, false]
  )
})

test('T-UI-051 the grid has no short row at two, three or four columns', ({ assert }) => {
  const cards = Array.from({ length: 8 }, (_, index) => homeCardPlacement(index))
  const shownInThree = cards.filter((card) => !card.hiddenInThreeColumns).length
  assert.equal(shownInThree % 3, 0)
  assert.equal(cards.length % 2, 0)
  assert.equal(cards.length % 4, 0)
  assert.deepEqual(
    cards.map((card) => card.hiddenInThreeColumns),
    [false, false, false, false, false, false, true, true]
  )
})
