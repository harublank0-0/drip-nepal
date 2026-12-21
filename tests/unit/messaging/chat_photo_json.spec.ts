import { test } from '@japa/runner'
import { chatPhotoJson } from '#transformers/messaging/chat_photo_json'
import { messageJson, shopMessageJson } from '#transformers/messaging/message_json'

/*
 * T-SHOP-021 (docs/06 §13.8 "Photos"; openapi `ChatPhoto`, `ConversationMessage`; chat part C5,
 * proposed): the one function that makes a photo's two addresses (ruling P2). The customer's
 * side, a signed-in customer or a guest, and the shop's side each get the paths of their own view
 * operation, `{size}` being `thumb` or `full`; the photo holds its ID and size and nothing of the
 * store: no key, no bucket, no host.
 */

const CONVERSATION = '01939b10-5c00-7000-8000-000000000001'
const PHOTO = { id: '01939b10-5c31-7b02-8c4e-3a7f9b2d5e81', width: 1600, height: 1200 }

test.group('T-SHOP-021 chatPhotoJson', () => {
  test('T-SHOP-021 the customer’s addresses are the paths of viewChatPhoto, for an account and for a guest', ({
    assert,
  }) => {
    for (const side of ['customer', 'guest'] as const) {
      assert.deepEqual(chatPhotoJson(PHOTO, CONVERSATION, { side }), {
        id: PHOTO.id,
        width: 1600,
        height: 1200,
        thumb_url: `/api/v1/conversations/${CONVERSATION}/photos/${PHOTO.id}/thumb`,
        full_url: `/api/v1/conversations/${CONVERSATION}/photos/${PHOTO.id}/full`,
      })
    }
  })

  test('T-SHOP-021 the shop’s addresses are the paths of viewShopChatPhoto, with the shop’s slug', ({
    assert,
  }) => {
    const base = `/api/v1/seller/shops/kathmandu-threads/conversations/${CONVERSATION}/photos`
    assert.deepEqual(
      chatPhotoJson(PHOTO, CONVERSATION, { side: 'shop', shopSlug: 'kathmandu-threads' }),
      {
        id: PHOTO.id,
        width: 1600,
        height: 1200,
        thumb_url: `${base}/${PHOTO.id}/thumb`,
        full_url: `${base}/${PHOTO.id}/full`,
      }
    )
  })

  test('T-SHOP-021 a photo has five members in the order of the schema, and no key or address of the store', ({
    assert,
  }) => {
    const json = chatPhotoJson(PHOTO, CONVERSATION, { side: 'customer' })
    assert.deepEqual(Object.keys(json), ['id', 'width', 'height', 'thumb_url', 'full_url'])
    for (const member of [json.thumb_url, json.full_url]) {
      assert.match(member, /^\/api\/v1\//)
      assert.notMatch(member, /chat-uploads|\/chat\/|https?:|\?/)
    }
  })

  test('T-SHOP-021 a message holds its photos in order with the reader’s addresses, and a count that does not shrink', ({
    assert,
  }) => {
    const second = { id: '01939b10-5c32-7b02-8c4e-3a7f9b2d5e82', width: 480, height: 640 }
    const row = {
      id: '01939b10-5c40-7000-8000-000000000000',
      conversationId: CONVERSATION,
      side: 'shop' as const,
      kind: 'message' as const,
      body: null,
      // Three photos were sent and one has been removed by hand.
      photoCount: 3,
      photos: [PHOTO, second],
      createdAt: new Date('2026-12-21T09:40:12.104Z'),
    }
    const asCustomer = messageJson(row, null, { side: 'guest' })
    assert.isNull(asCustomer.body)
    assert.equal(asCustomer.photo_count, 3)
    assert.deepEqual(
      asCustomer.photos.map((photo) => photo.id),
      [PHOTO.id, second.id]
    )
    assert.equal(
      asCustomer.photos[1].full_url,
      `/api/v1/conversations/${CONVERSATION}/photos/${second.id}/full`
    )

    const asShop = shopMessageJson(row, null, false, 'kathmandu-threads')
    assert.equal(
      asShop.photos[0].thumb_url,
      `/api/v1/seller/shops/kathmandu-threads/conversations/${CONVERSATION}/photos/${PHOTO.id}/thumb`
    )
    assert.deepEqual(Object.keys(asShop), [
      'id',
      'side',
      'kind',
      'body',
      'item',
      'photo_count',
      'photos',
      'created_at',
      'written_as_guest',
    ])
  })
})
