import { test } from '@japa/runner'
import { LISTING_EAGER_CARDS, listingCardPlacement } from '#shared/ui/listing_grid'

/*
 * T-UI-046 (its unit part): how the cards of a listing page's grid load
 * (docs/08 §10.4): the first card's photo is the page's one high-priority
 * image, the first four are eager and the rest lazy.
 */
test.group('T-UI-046 how a listing page loads its card photos', () => {
  const page = Array.from({ length: 24 }, (_, index) => listingCardPlacement(index))

  test('T-UI-046 exactly one card, the first, is high priority', ({ assert }) => {
    assert.deepEqual(
      page.flatMap((card, index) => (card.priority ? [index] : [])),
      [0]
    )
  })

  test('T-UI-046 the first four cards are eager and the rest lazy', ({ assert }) => {
    assert.equal(LISTING_EAGER_CARDS, 4)
    assert.deepEqual(
      page.map((card) => card.eager),
      page.map((_, index) => index < 4)
    )
  })
})
