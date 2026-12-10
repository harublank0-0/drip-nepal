import { test } from '@japa/runner'
import { HOME_ARRIVALS, HOME_CARDS_IN_THREE_COLUMNS, homeCardPlacement } from '#shared/ui/home_grid'

/*
 * T-UI-051 (the unit part, the home grid; docs/08 §6.2, §10.4): of the eight
 * cards the home page shows, none is eager or high priority (the hero's photo
 * is the LCP element, and the grid sits below it), so the page names no
 * loading for a card, and from the seventh on a card is hidden while the grid
 * has three columns, so no row is short at two, three or four columns.
 */
test("T-UI-051 a card names no loading: the hero holds the page's one high-priority photo", ({
  assert,
}) => {
  for (let index = 0; index < HOME_ARRIVALS; index++) {
    // Only the three-column rule is left; ProductCard's defaults are lazy and normal priority.
    assert.deepEqual(Object.keys(homeCardPlacement(index)), ['hiddenInThreeColumns'], `${index}`)
  }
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
  // The hidden ones are the last, so the first six stay in order.
  assert.deepEqual(
    cards.map((card) => card.hiddenInThreeColumns),
    [false, false, false, false, false, false, true, true]
  )
})
