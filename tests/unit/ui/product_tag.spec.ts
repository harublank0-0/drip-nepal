import { test } from '@japa/runner'
import { productTag } from '#shared/ui/product_tag'
import { listingPageCardJson } from '#transformers/catalog/storefront_transformer'

/*
 * T-UI-066 (the mustard tag on a product card; docs/08 §4.3): a reduced
 * product says by how much, or "Sale" when its prices differ; one listed in
 * the last 14 days says "New"; a sold out one says neither.
 */
const NOW = new Date('2026-12-14T06:00:00Z')
const npr = (amount_minor: number) => ({ amount_minor, currency: 'NPR' })
const card = (over: Partial<Parameters<typeof productTag>[0]> = {}) => ({
  price_min: npr(388000),
  price_max: npr(388000),
  compare_at: null,
  in_stock: true,
  published_at: '2026-10-01T00:00:00Z',
  ...over,
})

test.group('T-UI-066 the tag on a product card', () => {
  test('T-UI-066 one reduced price says the whole percent, never rounded up', ({ assert }) => {
    assert.deepEqual(productTag(card({ compare_at: npr(485000) }), NOW), {
      kind: 'sale',
      percent: 20,
    })
    // 19.9 %, said as 19.
    assert.deepEqual(productTag(card({ compare_at: npr(484400) }), NOW), {
      kind: 'sale',
      percent: 19,
    })
  })

  test('T-UI-066 a price range, or less than 1 % off, says only that it is a sale', ({
    assert,
  }) => {
    const range = card({ price_max: npr(450000), compare_at: npr(485000) })
    assert.deepEqual(productTag(range, NOW), { kind: 'sale', percent: null })
    assert.deepEqual(productTag(card({ compare_at: npr(388100) }), NOW), {
      kind: 'sale',
      percent: null,
    })
  })

  test('T-UI-066 an old price that is not higher is no sale', ({ assert }) => {
    assert.isNull(productTag(card({ compare_at: npr(388000) }), NOW))
  })

  test('T-UI-066 listed within 14 days is new; a sale comes first', ({ assert }) => {
    const fresh = { published_at: '2026-12-01T06:00:01Z' }
    assert.deepEqual(productTag(card(fresh), NOW), { kind: 'new' })
    assert.isNull(productTag(card({ published_at: '2026-11-30T06:00:00Z' }), NOW))
    assert.deepEqual(productTag(card({ ...fresh, compare_at: npr(485000) }), NOW), {
      kind: 'sale',
      percent: 20,
    })
  })

  test('T-UI-066 a sold out product has no tag', ({ assert }) => {
    const soldOut = card({
      in_stock: false,
      compare_at: npr(485000),
      published_at: '2026-12-13T00:00:00Z',
    })
    assert.isNull(productTag(soldOut, NOW))
  })

  test('T-UI-066 the page card carries the tag, decided on the server so both renders agree', ({
    assert,
  }) => {
    const pageCard = listingPageCardJson(
      {
        product_id: '1',
        public_id: 'abcd1234',
        slug: 'shirt',
        title: 'Shirt',
        shop_slug: 'pasal',
        shop_name: 'Pasal',
        brand_slug: null,
        brand_name: null,
        min_price_minor: 100_000,
        max_price_minor: 100_000,
        compare_at_price_minor: null,
        currency: 'NPR',
        in_stock: true,
        primary_image_keys: {},
        primary_image_alt: 'Shirt',
        published_at: new Date(),
      },
      'https://media.example'
    )
    assert.deepEqual(pageCard.tag, { kind: 'new' })
  })
})
