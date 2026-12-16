import { test } from '@japa/runner'
import { itemCardJson, type ProductCardSource } from '#transformers/messaging/item_card_json'
import { messageJson } from '#transformers/messaging/message_json'

/*
 * T-SHOP-016, the shape of an item card and of a message as the chat answers
 * show them (docs/06 §13.8 "Item cards"; openapi `ChatItemCard`,
 * `ConversationMessage`). The card's live values come from the reads of chat
 * part C2's later operations; here the transformer shapes what it is given, and
 * `tests/functional/messaging/start_and_send.spec.ts` reads a message over HTTP.
 */

const MEDIA = 'https://media.example.test/bucket'

const listing: NonNullable<ProductCardSource['listing']> = {
  slug: 'linen-kurta',
  publicId: '7K3M9QXA',
  minPriceMinor: 129900,
  currency: 'NPR',
  inStock: true,
  imageKeys: { 320: 'p/x/abc-320.webp', 640: 'p/x/abc-640.webp', 1280: 'p/x/abc-1280.webp' },
  imageAlt: 'Linen kurta, front',
}

test.group('T-SHOP-016 itemCardJson', () => {
  test('T-SHOP-016 a listed product in stock is live, with its page, widest image of at most 640 px and lowest price as Money', ({
    assert,
  }) => {
    const card = itemCardJson(
      { type: 'product', title: 'Linen kurta', listing },
      { side: 'customer' },
      MEDIA
    )
    assert.deepEqual(card, {
      type: 'product',
      title: 'Linen kurta',
      url: '/p/linen-kurta-7k3m9qxa',
      image: { src: `${MEDIA}/p/x/abc-640.webp`, alt: 'Linen kurta, front' },
      price: { amount_minor: 129900, currency: 'NPR' },
      availability: 'live',
    })
  })

  test('T-SHOP-016 a listed product with none in stock is sold out, and keeps its values', ({
    assert,
  }) => {
    const card = itemCardJson(
      { type: 'product', title: 'Linen kurta', listing: { ...listing, inStock: false } },
      { side: 'shop', shopSlug: 'kathmandu-threads' },
      MEDIA
    )
    assert.equal(card.type === 'product' && card.availability, 'sold_out')
    assert.equal(card.type === 'product' && card.url, '/p/linen-kurta-7k3m9qxa')
  })

  test('T-SHOP-016 a product that is not listed is unavailable: the title only', ({ assert }) => {
    const card = itemCardJson(
      { type: 'product', title: 'Linen kurta', listing: null },
      { side: 'customer' },
      MEDIA
    )
    assert.deepEqual(card, {
      type: 'product',
      title: 'Linen kurta',
      url: null,
      image: null,
      price: null,
      availability: 'unavailable',
    })
  })

  test('T-SHOP-016 an order card links the reader’s own page', ({ assert }) => {
    const order = {
      type: 'order',
      orderNumber: 'DN-4K7Q2M9',
      shopOrderNumber: 'DN-4K7Q2M9-2',
    } as const
    assert.deepEqual(itemCardJson(order, { side: 'customer' }, MEDIA), {
      type: 'order',
      shop_order_number: 'DN-4K7Q2M9-2',
      url: '/account/orders/DN-4K7Q2M9',
    })
    assert.deepEqual(itemCardJson(order, { side: 'shop', shopSlug: 'kathmandu-threads' }, MEDIA), {
      type: 'order',
      shop_order_number: 'DN-4K7Q2M9-2',
      url: '/seller/kathmandu-threads/orders/DN-4K7Q2M9-2',
    })
  })
})

test.group('T-SHOP-016 messageJson', () => {
  test('T-SHOP-016 a message has six members, and none names its author', ({ assert }) => {
    const json = messageJson({
      id: '01939b10-5c31-7b02-8c4e-3a7f9b2d5e81',
      side: 'customer',
      kind: 'message',
      body: 'Is M true to size?',
      createdAt: new Date('2026-12-16T09:40:12.104Z'),
    })
    assert.deepEqual(json, {
      id: '01939b10-5c31-7b02-8c4e-3a7f9b2d5e81',
      side: 'customer',
      kind: 'message',
      body: 'Is M true to size?',
      item: null,
      created_at: '2026-12-16T09:40:12.104Z',
    })
  })

  test('T-SHOP-016 a card message holds the card and no text', ({ assert }) => {
    const card = itemCardJson(
      { type: 'order', orderNumber: 'DN-4K7Q2M9', shopOrderNumber: 'DN-4K7Q2M9-1' },
      { side: 'customer' },
      MEDIA
    )
    const json = messageJson(
      {
        id: '01939b10-5c2f-7000-8000-000000000000',
        side: 'customer',
        kind: 'item',
        body: null,
        createdAt: new Date('2026-12-16T09:40:12.100Z'),
      },
      card
    )
    assert.isNull(json.body)
    assert.deepEqual(json.item, card)
    assert.equal(json.kind, 'item')
  })
})
