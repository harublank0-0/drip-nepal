import { test } from '@japa/runner'
import { HOME_ARRIVALS, HOME_CARDS_IN_THREE_COLUMNS, homeCardPlacement } from '#shared/ui/home_grid'

/*
 * T-UI-051 (the unit part, the home grid; docs/08 §6.2, §10.4): of the eight
 * cards the home page shows, only the first has a high-priority photo (the
 * LCP element, one per page), the first four load eagerly and the rest
 * lazily, and from the seventh on a card is hidden while the grid has three
 * columns, so no row is short at two, three or four columns.
 */
test('T-UI-051 one high-priority photo, four eager, the rest lazy', ({ assert }) => {
  const cards = Array.from({ length: HOME_ARRIVALS }, (_, index) => homeCardPlacement(index))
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
  const cards = Array.from({ length: HOME_ARRIVALS }, (_, index) => homeCardPlacement(index))
  // Two and four columns fill every row of what the page shows; three columns show a multiple of three.
  assert.equal(HOME_ARRIVALS % 4, 0)
  assert.equal(HOME_CARDS_IN_THREE_COLUMNS % 3, 0)
  assert.isAtMost(HOME_CARDS_IN_THREE_COLUMNS, HOME_ARRIVALS)
  assert.equal(
    cards.filter((card) => !card.hiddenInThreeColumns).length,
    HOME_CARDS_IN_THREE_COLUMNS
  )
})
