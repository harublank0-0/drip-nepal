import { test } from '@japa/runner'
import { randomBytes, randomUUID } from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import type { Assert } from '@japa/assert'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { MIGRATOR_CONNECTION } from '#tests/support/database'
import {
  accepted,
  chatImageValues,
  conversationPhotoValues,
  conversationValues,
  insertChatImage,
  insertConversation,
  insertShop,
  insertShopOrder,
  insertUser,
  messageValues,
  next,
  refused,
  shopValues,
  type ConversationRef,
  type Row,
} from '#tests/support/schema_rows'

/*
 * T-SHOP-124 (docs/04a §7.13, §14.5, §14.10; chat part C5): the tables of photos in chat.
 * `media_assets` gains the kind `chat_image`, which may have no uploader (a guest has no user),
 * may never have derived keys (it is private for certain) and alone may have `delete_after`;
 * `conversation_messages` gains `photo_count`, which lets a message have photos and no text; and
 * `conversation_photos` ties one `chat_image` to one chat and one side from the moment of the
 * upload, and to a message of that chat and a position once Send has put it there. The CHECKs
 * that make a value required also have their cases in `state_checks.spec.ts` (T-ARCH-015), and
 * the lists of values equal their TypeScript arrays in `vocabularies.spec.ts` (T-ARCH-011).
 *
 * Rows are inserted directly, as the runtime would, and each test is rolled back. Every expected
 * refusal runs in its own savepoint and asserts the SQLSTATE and the constraint name; valid rows
 * are accepted first, so each refusal is about the one thing it breaks. The last tests run the
 * files of this part down and up again as the migrator, in transactions they roll back, and
 * check that `down()` refuses while a chat image, a message without text or a photo row exists.
 */

function into(table: string, values: Row) {
  return (trx: TransactionClientContract) => trx.table(table).insert(values)
}

const OTHER_KINDS = ['product_image', 'shop_logo', 'shop_banner', 'kyc_document'] as const

// The columns of a media asset of `kind` that is not a chat photo: it needs an uploader, which
// `values` gives, and has no `delete_after`.
function kindValues(shopId: string, kind: string, values: Row = {}): Row {
  return {
    shop_id: shopId,
    kind,
    ...(kind === 'kyc_document' ? { document_type: 'owner_identity_document' } : {}),
    original_key: `uploads/${randomUUID()}`,
    mime: 'image/jpeg',
    bytes: 2048,
    ...values,
  }
}

async function insertAsset(shopId: string, kind: string, uploadedBy: string) {
  const [row] = await db
    .table('media_assets')
    .insert(kindValues(shopId, kind, { uploaded_by: uploadedBy }))
    .returning('id')
  return row.id as string
}

// The columns that make an upload `ready` (docs/04a §7.13), without derived keys.
function readyValues(): Row {
  return {
    status: 'ready',
    upload_etag: 'etag-1',
    upload_bytes: 2048,
    sha256: randomBytes(32),
    processed_at: db.raw('now()'),
    width: 1200,
    height: 900,
  }
}

test.group('T-SHOP-124 media_assets and the kind chat_image', () => {
  test('T-SHOP-124 a chat_image may have no uploader, every other kind needs one (23514)', async ({
    assert,
  }) => {
    const shopId = await insertShop()
    const userId = await insertUser()

    await accepted(
      assert,
      into('media_assets', chatImageValues(shopId)),
      'a chat image, no uploader'
    )
    await accepted(
      assert,
      into('media_assets', chatImageValues(shopId, { uploaded_by: userId })),
      'a chat image with an uploader'
    )
    for (const kind of OTHER_KINDS) {
      await accepted(
        assert,
        into('media_assets', kindValues(shopId, kind, { uploaded_by: userId })),
        `a ${kind} with an uploader`
      )
      await refused(
        assert,
        into('media_assets', kindValues(shopId, kind, { uploaded_by: null })),
        { code: '23514', constraint: 'media_assets_uploader_check' },
        `a ${kind} without an uploader`
      )
    }
  })

  test('T-SHOP-124 a chat_image has no derived keys, whoever uploaded it, and another kind may (23514)', async ({
    assert,
  }) => {
    const shopId = await insertShop()
    const userId = await insertUser()
    const derived = JSON.stringify({ '480': 'chat/thumb.webp' })
    const check = { code: '23514', constraint: 'media_assets_chat_private_check' }

    await refused(
      assert,
      into('media_assets', chatImageValues(shopId, { derived_keys: derived })),
      check,
      'a guest chat image with derived keys'
    )
    await refused(
      assert,
      into('media_assets', chatImageValues(shopId, { uploaded_by: userId, derived_keys: derived })),
      check,
      'a chat image of a user with derived keys'
    )
    await accepted(
      assert,
      into(
        'media_assets',
        kindValues(shopId, 'product_image', { uploaded_by: userId, derived_keys: derived })
      ),
      'a product image with derived keys'
    )
  })

  test('T-SHOP-124 only a chat_image has delete_after (23514), and it may have none', async ({
    assert,
  }) => {
    const shopId = await insertShop()
    const userId = await insertUser()

    await accepted(assert, into('media_assets', chatImageValues(shopId)), 'a chat image with it')
    await accepted(
      assert,
      into('media_assets', chatImageValues(shopId, { delete_after: null })),
      'a chat image without it'
    )
    for (const kind of OTHER_KINDS) {
      await refused(
        assert,
        into(
          'media_assets',
          kindValues(shopId, kind, { uploaded_by: userId, delete_after: db.raw('now()') })
        ),
        { code: '23514', constraint: 'media_assets_delete_after_check' },
        `a ${kind} with delete_after`
      )
    }
  })

  test('T-SHOP-124 a ready chat_image has width, height, sha256 and no derived keys; a ready product_image still needs them (23514)', async ({
    assert,
  }) => {
    const shopId = await insertShop()
    const userId = await insertUser()
    const check = { code: '23514', constraint: 'media_assets_ready_check' }
    const readyChat = (values: Row = {}) =>
      into('media_assets', chatImageValues(shopId, { ...readyValues(), ...values }))

    await accepted(assert, readyChat(), 'a ready chat image, no derived keys')
    for (const column of ['width', 'height', 'sha256', 'processed_at']) {
      await refused(
        assert,
        readyChat({ [column]: null }),
        check,
        `a ready chat image without ${column}`
      )
    }

    const readyProduct = (values: Row = {}) =>
      into(
        'media_assets',
        kindValues(shopId, 'product_image', { ...readyValues(), uploaded_by: userId, ...values })
      )
    await refused(assert, readyProduct(), check, 'a ready product image without derived keys')
    await accepted(
      assert,
      readyProduct({ derived_keys: JSON.stringify({ '800': 'p/800.webp' }) }),
      'a ready product image with derived keys'
    )
    await refused(
      assert,
      readyProduct({ derived_keys: JSON.stringify({ '800': 'p/800.webp' }), width: null }),
      check,
      'a ready product image without width'
    )
    await accepted(
      assert,
      into(
        'media_assets',
        kindValues(shopId, 'kyc_document', {
          ...readyValues(),
          uploaded_by: userId,
          width: null,
          height: null,
        })
      ),
      'a ready KYC document has neither width nor height'
    )
  })

  test('T-SHOP-124 the kind list ends with chat_image and refuses another value (23514), and a chat_image is never a PDF', async ({
    assert,
  }) => {
    const shopId = await insertShop()
    const userId = await insertUser()

    await refused(
      assert,
      into(
        'media_assets',
        chatImageValues(shopId, { kind: 'chat_photo', uploaded_by: userId, delete_after: null })
      ),
      { code: '23514', constraint: 'media_assets_kind_check' },
      'an unknown kind'
    )
    await refused(
      assert,
      into('media_assets', chatImageValues(shopId, { mime: 'application/pdf' })),
      { code: '23514', constraint: 'media_assets_mime_check' },
      'a chat image that is a PDF'
    )
  })

  test('T-SHOP-124 the index of the clean-up exists, is valid and is partial on delete_after', async ({
    assert,
  }) => {
    const { rows } = await db.rawQuery(
      `SELECT pg_indexes.indexdef, pg_index.indisvalid
         FROM pg_indexes
         JOIN pg_class ON pg_class.relname = pg_indexes.indexname
         JOIN pg_index ON pg_index.indexrelid = pg_class.oid
        WHERE pg_indexes.indexname = 'media_assets_delete_after_idx'`
    )
    assert.lengthOf(rows, 1)
    assert.isTrue(rows[0].indisvalid, 'a failed CONCURRENTLY build leaves an INVALID index')
    const definition = (rows[0].indexdef as string).replace(/\s+/g, ' ')
    assert.match(definition, /ON public\.media_assets USING btree \(delete_after\)/)
    assert.include(definition, 'delete_after IS NOT NULL')
    assert.match(definition, /status <> 'deleted'::text/)
  })
})

test.group('T-SHOP-124 conversation_messages and photo_count', () => {
  test('T-SHOP-124 a message inserted as the previous release inserts it has no photos', async ({
    assert,
  }) => {
    const conversation = await insertConversation(await insertShop())
    const [row] = await db
      .table('conversation_messages')
      .insert(messageValues(conversation))
      .returning('photo_count')

    assert.strictEqual(row.photo_count, 0)
  })

  test('T-SHOP-124 a message needs text or a photo, and the text it has is 1 to 2,000 characters (23514)', async ({
    assert,
  }) => {
    const conversation = await insertConversation(await insertShop())
    const message = (values: Row) =>
      into('conversation_messages', messageValues(conversation, values))
    const check = { code: '23514', constraint: 'conversation_messages_message_check' }

    await accepted(assert, message({ photo_count: 0 }), 'text, no photo')
    await accepted(assert, message({ body: null, photo_count: 1 }), 'one photo, no text')
    await accepted(assert, message({ body: null, photo_count: 5 }), 'five photos, no text')
    await accepted(assert, message({ photo_count: 5 }), 'five photos with text')
    await accepted(
      assert,
      message({ body: 'a'.repeat(2000), photo_count: 2 }),
      '2,000 characters with photos'
    )
    await accepted(
      assert,
      message({ author_side: 'shop', body: null, photo_count: 1 }),
      "a shop's photo without text"
    )

    await refused(assert, message({ body: null }), check, 'no text and no photo')
    await refused(assert, message({ body: null, photo_count: 0 }), check, 'no text, 0 photos')
    await refused(
      assert,
      message({ body: '', photo_count: 1 }),
      check,
      'an empty text with a photo'
    )
    await refused(
      assert,
      message({ body: 'a'.repeat(2001), photo_count: 1 }),
      check,
      '2,001 characters with a photo'
    )
    await refused(
      assert,
      message({ body: null, photo_count: 1, client_message_id: null }),
      check,
      'a photo message without its client_message_id'
    )
  })

  test('T-SHOP-124 photo_count runs 0 to 5 and an item card has none (23514)', async ({
    assert,
  }) => {
    const shopId = await insertShop()
    const conversation = await insertConversation(shopId)
    const shopOrder = await insertShopOrder(shopId)
    const message = (values: Row) =>
      into('conversation_messages', messageValues(conversation, values))
    const card = (values: Row = {}) =>
      message({
        kind: 'item',
        body: null,
        client_message_id: null,
        shop_order_id: shopOrder.id,
        ...values,
      })
    const check = { code: '23514', constraint: 'conversation_messages_photo_count_check' }

    await refused(assert, message({ photo_count: 6 }), check, '6 photos with text')
    await refused(assert, message({ body: null, photo_count: 6 }), check, '6 photos without text')
    await refused(assert, message({ photo_count: -1 }), check, '-1 photos')
    await accepted(assert, card(), 'a card with no photo')
    await refused(assert, card({ photo_count: 1 }), check, 'a card with 1 photo')
  })
})

// A conversation in a new shop, one image of that shop, and a message that holds photos.
async function scene() {
  const shopId = await insertShop()
  const conversation = await insertConversation(shopId)
  return { shopId, conversation, mediaId: await insertChatImage(shopId) }
}

async function insertPhotoMessage(conversation: ConversationRef) {
  const [row] = await db
    .table('conversation_messages')
    .insert(messageValues(conversation, { body: null, photo_count: 1 }))
    .returning('id')
  return row.id as string
}

async function photosOf(conversationId: string) {
  const rows = await db
    .from('conversation_photos')
    .where('conversation_id', conversationId)
    .select('media_asset_id')
  return rows.map((row) => row.media_asset_id as string).sort()
}

async function assetExists(id: string) {
  return (await db.from('media_assets').where('id', id).first()) !== null
}

test.group('T-SHOP-124 conversation_photos', () => {
  test('T-SHOP-124 a photo is in no message or in a message at position 1 to 5, never one without the other (23514)', async ({
    assert,
  }) => {
    const { conversation, mediaId } = await scene()
    const messageId = await insertPhotoMessage(conversation)
    const photo = (values: Row = {}) =>
      into('conversation_photos', conversationPhotoValues(conversation, mediaId, values))
    const check = { code: '23514', constraint: 'conversation_photos_sent_check' }

    await accepted(assert, photo(), 'a photo that no message holds yet')
    await accepted(assert, photo({ message_id: messageId, position: 1 }), 'position 1')
    await accepted(assert, photo({ message_id: messageId, position: 5 }), 'position 5')
    await refused(assert, photo({ message_id: messageId }), check, 'a message without a position')
    await refused(assert, photo({ position: 1 }), check, 'a position without a message')
    await refused(assert, photo({ message_id: messageId, position: 0 }), check, 'position 0')
    await refused(assert, photo({ message_id: messageId, position: 6 }), check, 'position 6')
  })

  test('T-SHOP-124 a message holds a position once (23505), unsent photos never collide, and an image holds one photo (23505)', async ({
    assert,
  }) => {
    const { shopId, conversation, mediaId } = await scene()
    const second = await insertChatImage(shopId)
    const third = await insertChatImage(shopId)
    const messageId = await insertPhotoMessage(conversation)
    const otherMessageId = await insertPhotoMessage(conversation)
    await db
      .table('conversation_photos')
      .insert(
        conversationPhotoValues(conversation, mediaId, { message_id: messageId, position: 1 })
      )

    await refused(
      assert,
      into(
        'conversation_photos',
        conversationPhotoValues(conversation, second, { message_id: messageId, position: 1 })
      ),
      { code: '23505', constraint: 'conversation_photos_position_key' },
      'the same position of one message'
    )
    await accepted(
      assert,
      into(
        'conversation_photos',
        conversationPhotoValues(conversation, second, { message_id: messageId, position: 2 })
      ),
      'the next position of the message'
    )
    await accepted(
      assert,
      into(
        'conversation_photos',
        conversationPhotoValues(conversation, second, { message_id: otherMessageId, position: 1 })
      ),
      'position 1 of another message'
    )

    // Two photos that no message holds have a null message and position, which are never equal.
    await db.table('conversation_photos').insert(conversationPhotoValues(conversation, second))
    await accepted(
      assert,
      into('conversation_photos', conversationPhotoValues(conversation, third)),
      'a second unsent photo in the chat'
    )

    await refused(
      assert,
      into('conversation_photos', conversationPhotoValues(conversation, mediaId, { side: 'shop' })),
      { code: '23505', constraint: 'conversation_photos_pkey' },
      'the same image in a second row'
    )
  })

  test('T-SHOP-124 side is customer or shop (23514, 23502), and media_kind is chat_image by default and only (23514)', async ({
    assert,
  }) => {
    const { conversation, mediaId } = await scene()
    const photo = (values: Row = {}) =>
      into('conversation_photos', conversationPhotoValues(conversation, mediaId, values))

    await accepted(assert, photo({ side: 'customer' }), 'the customer side')
    await accepted(assert, photo({ side: 'shop' }), 'the shop side')
    await refused(
      assert,
      photo({ side: 'guest' }),
      { code: '23514', constraint: 'conversation_photos_side_check' },
      'another side'
    )
    await refused(assert, photo({ side: null }), { code: '23502', message: /"side"/ }, 'no side')
    await refused(
      assert,
      photo({ media_kind: 'product_image' }),
      { code: '23514', constraint: 'conversation_photos_media_kind_check' },
      'another media kind'
    )

    await db.table('conversation_photos').insert(conversationPhotoValues(conversation, mediaId))
    const row = await db.from('conversation_photos').where('media_asset_id', mediaId).firstOrFail()
    assert.equal(row.media_kind, 'chat_image')
    assert.isNull(row.message_id)
    assert.isNull(row.position)
    assert.isNotNull(row.created_at)
  })

  test('T-SHOP-124 a photo needs an image of its own shop and kind, and a chat of its own shop (23503)', async ({
    assert,
  }) => {
    const { shopId, conversation, mediaId } = await scene()
    const userId = await insertUser()
    const otherShopId = await insertShop()
    const otherChat = await insertConversation(otherShopId)
    const photo = (
      media: string,
      values: Row = {},
      chat: { id: string; shopId: string } = conversation
    ) => into('conversation_photos', conversationPhotoValues(chat, media, values))

    await accepted(assert, photo(mediaId), 'an image and a chat of one shop')
    await refused(
      assert,
      photo(await insertChatImage(otherShopId)),
      { code: '23503', constraint: 'conversation_photos_asset_fkey' },
      "another shop's image"
    )
    await refused(
      assert,
      photo(await insertAsset(shopId, 'product_image', userId)),
      { code: '23503', constraint: 'conversation_photos_asset_fkey' },
      'a product image of the same shop'
    )
    await refused(
      assert,
      photo(await insertAsset(shopId, 'kyc_document', userId)),
      { code: '23503', constraint: 'conversation_photos_asset_fkey' },
      'a KYC document of the same shop'
    )
    await refused(
      assert,
      photo(randomUUID()),
      { code: '23503', constraint: 'conversation_photos_asset_fkey' },
      'an unknown image'
    )
    await refused(
      assert,
      photo(mediaId, {}, { id: otherChat.id, shopId }),
      { code: '23503', constraint: 'conversation_photos_conversation_fkey' },
      "another shop's chat"
    )
    await refused(
      assert,
      photo(mediaId, {}, { id: randomUUID(), shopId }),
      { code: '23503', constraint: 'conversation_photos_conversation_fkey' },
      'an unknown chat'
    )
    await refused(
      assert,
      photo(mediaId, { message_id: randomUUID(), position: 1 }),
      { code: '23503', constraint: 'conversation_photos_message_fkey' },
      'an unknown message'
    )
  })

  test('T-SHOP-124 a photo is in a message of its own chat only: another chat of the same shop, or of another shop, is refused (23503)', async ({
    assert,
  }) => {
    const { shopId, conversation, mediaId } = await scene()
    const ownMessageId = await insertPhotoMessage(conversation)
    const sameShopChat = await insertConversation(shopId)
    const sameShopMessageId = await insertPhotoMessage(sameShopChat)
    const otherShopChat = await insertConversation(await insertShop())
    const otherShopMessageId = await insertPhotoMessage(otherShopChat)
    const photo = (messageId: string) =>
      into(
        'conversation_photos',
        conversationPhotoValues(conversation, mediaId, { message_id: messageId, position: 1 })
      )
    const check = { code: '23503', constraint: 'conversation_photos_message_fkey' }

    await accepted(assert, photo(ownMessageId), 'a message of its own chat')
    await refused(assert, photo(sameShopMessageId), check, 'a message of another chat of the shop')
    await refused(assert, photo(otherShopMessageId), check, "a message of another shop's chat")
    // An unsent photo has no message, so the key checks nothing (MATCH SIMPLE).
    await accepted(
      assert,
      into('conversation_photos', conversationPhotoValues(conversation, mediaId)),
      'a photo in no message'
    )
  })

  test('T-SHOP-124 the key of a message and its chat is a unique constraint, built as a valid index', async ({
    assert,
  }) => {
    const { rows } = await db.rawQuery(
      `SELECT con.contype, pg_get_constraintdef(con.oid) AS definition,
              idx.indisvalid, idx.indisunique, idx.indpred IS NULL AS whole
         FROM pg_constraint con
         JOIN pg_index idx ON idx.indexrelid = con.conindid
        WHERE con.conname = 'conversation_messages_id_conversation_id_key'`
    )
    assert.lengthOf(rows, 1)
    assert.equal(rows[0].contype, 'u')
    assert.equal(rows[0].definition, 'UNIQUE (id, conversation_id)')
    assert.isTrue(rows[0].indisvalid, 'a failed CONCURRENTLY build leaves an INVALID index')
    assert.isTrue(rows[0].indisunique)
    assert.isTrue(rows[0].whole, 'a foreign key cannot use a partial index')
  })

  test("T-SHOP-124 deleting a conversation deletes its photo rows, sent or not, and no other chat's, and leaves the media rows", async ({
    assert,
  }) => {
    const { shopId, conversation, mediaId } = await scene()
    const unsentMediaId = await insertChatImage(shopId)
    const other = await insertConversation(shopId)
    const otherMediaId = await insertChatImage(shopId)
    const messageId = await insertPhotoMessage(conversation)
    await db
      .table('conversation_photos')
      .insert([
        conversationPhotoValues(conversation, mediaId, { message_id: messageId, position: 1 }),
        conversationPhotoValues(conversation, unsentMediaId),
        conversationPhotoValues(other, otherMediaId),
      ])
    assert.sameMembers(await photosOf(conversation.id), [mediaId, unsentMediaId])

    await db.from('conversations').where('id', conversation.id).delete()

    // The unsent photo has no message, so only the conversation's own key deletes its row.
    assert.deepEqual(await photosOf(conversation.id), [], 'both photo rows go with their chat')
    assert.deepEqual(await photosOf(other.id), [otherMediaId], "the other chat's photo stays")
    // Nothing deletes them: a conversation's photos are released (docs/04a §7.13) before it goes.
    for (const id of [mediaId, unsentMediaId, otherMediaId]) {
      assert.isTrue(await assetExists(id), 'the media row stays')
    }
  })

  test('T-SHOP-124 deleting a message deletes its photos, and a photo holds its media row (23001)', async ({
    assert,
  }) => {
    const { shopId, conversation, mediaId } = await scene()
    const keptMediaId = await insertChatImage(shopId)
    const messageId = await insertPhotoMessage(conversation)
    const keptMessageId = await insertPhotoMessage(conversation)
    await db.table('conversation_photos').insert([
      conversationPhotoValues(conversation, mediaId, { message_id: messageId, position: 1 }),
      conversationPhotoValues(conversation, keptMediaId, {
        message_id: keptMessageId,
        position: 1,
      }),
    ])

    await refused(
      assert,
      (trx) => trx.from('media_assets').where('id', mediaId).delete(),
      { code: '23001', constraint: 'conversation_photos_asset_fkey' },
      'delete the media row of a photo'
    )

    await db.from('conversation_messages').where('id', messageId).delete()
    assert.deepEqual(
      await photosOf(conversation.id),
      [keptMediaId],
      "only the message's photo goes"
    )
    assert.isTrue(await assetExists(mediaId), 'the media row stays')
  })

  test("T-SHOP-124 the index of a conversation's cascade exists", async ({ assert }) => {
    const { rows } = await db.rawQuery(
      `SELECT indexdef FROM pg_indexes WHERE indexname = 'conversation_photos_conversation_idx'`
    )
    assert.lengthOf(rows, 1)
    assert.match((rows[0].indexdef as string).replace(/\s+/g, ' '), /\(conversation_id\)$/)
  })
})

const ROLES = ['dripnepal_app', 'dripnepal_readonly']
const PRIVILEGES = ['SELECT', 'INSERT', 'UPDATE', 'DELETE']

type Querying = Pick<TransactionClientContract, 'rawQuery'>

// The roles that exist: a developer's database may lack them, and then there is nothing to check.
async function existingRoles(client: Querying) {
  const { rows } = await client.rawQuery(
    `SELECT rolname FROM pg_roles WHERE rolname IN (?, ?)`,
    ROLES
  )
  const found = (rows as { rolname: string }[]).map((row) => row.rolname)
  return ROLES.filter((role) => found.includes(role))
}

// The privileges of `role` on `conversation_photos` among SELECT, INSERT, UPDATE and DELETE.
async function privilegesOf(client: Querying, role: string) {
  const granted: string[] = []
  for (const privilege of PRIVILEGES) {
    const { rows } = await client.rawQuery(`SELECT has_table_privilege(?, ?, ?) AS granted`, [
      role,
      'conversation_photos',
      privilege,
    ])
    if (rows[0].granted) granted.push(privilege)
  }
  return granted
}

// The lines that `sql` selects as `line`, sorted here so that the order does not depend on the
// database's collation.
async function lines(client: Querying, sql: string, bindings: string[] = []) {
  const { rows } = await client.rawQuery(sql, bindings)
  return (rows as { line: string }[]).map((row) => row.line).sort()
}

// Every column this part adds, as `table.column: type, null or not null, default`, and the
// uploader of `media_assets`, which this part makes optional.
function columnLines(client: Querying) {
  return lines(
    client,
    `SELECT table_name || '.' || column_name || ': ' || data_type || ', ' ||
            CASE is_nullable WHEN 'YES' THEN 'null' ELSE 'not null' END ||
            ', default ' || COALESCE(column_default, 'none') AS line
       FROM information_schema.columns
      WHERE table_schema = 'public'
        AND (table_name = 'conversation_photos'
             OR (table_name = 'media_assets' AND column_name IN ('delete_after', 'uploaded_by'))
             OR (table_name = 'conversation_messages' AND column_name = 'photo_count'))`
  )
}

const COLUMNS_AFTER_UP = [
  'conversation_messages.photo_count: smallint, not null, default 0',
  'conversation_photos.conversation_id: uuid, not null, default none',
  'conversation_photos.created_at: timestamp with time zone, not null, default now()',
  'conversation_photos.media_asset_id: uuid, not null, default none',
  "conversation_photos.media_kind: text, not null, default 'chat_image'::text",
  'conversation_photos.message_id: uuid, null, default none',
  'conversation_photos.position: smallint, null, default none',
  'conversation_photos.shop_id: uuid, not null, default none',
  'conversation_photos.side: text, not null, default none',
  'media_assets.delete_after: timestamp with time zone, null, default none',
  'media_assets.uploaded_by: uuid, null, default none',
].sort()

// Every constraint this part adds or changes.
const CONSTRAINTS = [
  'conversation_messages_message_check',
  'conversation_messages_photo_count_check',
  'conversation_photos_asset_fkey',
  'conversation_photos_conversation_fkey',
  'conversation_photos_media_kind_check',
  'conversation_photos_message_fkey',
  'conversation_photos_pkey',
  'conversation_photos_position_key',
  'conversation_photos_sent_check',
  'conversation_photos_side_check',
  'media_assets_chat_private_check',
  'media_assets_delete_after_check',
  'media_assets_kind_check',
  'media_assets_ready_check',
  'media_assets_uploader_check',
]

test.group('T-SHOP-124 columns, constraints and grants', () => {
  test('T-SHOP-124 the new columns have the types, nulls and defaults of docs/04a §7.13, §14.5 and §14.10', async ({
    assert,
  }) => {
    assert.deepEqual(await columnLines(db), COLUMNS_AFTER_UP)
  })

  test('T-SHOP-124 every constraint this part added is validated', async ({ assert }) => {
    const rows = await db
      .from('pg_constraint')
      .whereIn('conname', CONSTRAINTS)
      .select('conname', 'convalidated')
    assert.sameMembers(
      rows.map((row) => row.conname as string),
      CONSTRAINTS,
      'every constraint exists'
    )
    const unvalidated = rows.filter((row) => !row.convalidated).map((row) => row.conname)
    assert.deepEqual(unvalidated, [], 'left NOT VALID: its validate file did not run')
  })

  test('T-SHOP-124 the app role reads and writes the table, the read-only role reads it', async ({
    assert,
  }) => {
    const roles = await existingRoles(db)
    // A database without the roles (a developer's) has nothing to check.
    if (roles.includes('dripnepal_app')) {
      assert.deepEqual(await privilegesOf(db, 'dripnepal_app'), PRIVILEGES)
    }
    if (roles.includes('dripnepal_readonly')) {
      assert.deepEqual(await privilegesOf(db, 'dripnepal_readonly'), ['SELECT'])
    }
  })
})

// The files of this part, in order (database/migrations/), but the four of the two indexes:
// `CREATE INDEX CONCURRENTLY` cannot run inside the transaction that these tests roll back, and
// the file that turns the index of `conversation_messages (id, conversation_id)` into a
// constraint drops that index in its `down()`, which the `up()` could not build again. The test
// database is built with all of them, and the key stays where it is while these tests run the
// other files down and up (its own test is above).
const ALTER_MEDIA = '1797394208531_alter_media_assets_chat_photos'
const ALTER_MESSAGES = '1797394210031_alter_conversation_messages_photo_count'
const CREATE_PHOTOS = '1797394212031_create_conversation_photos'
const MIGRATIONS = [
  ALTER_MEDIA,
  '1797394209031_validate_media_assets_chat_photo_constraints',
  ALTER_MESSAGES,
  '1797394210531_validate_conversation_messages_photo_constraints',
  CREATE_PHOTOS,
  '1797394212531_grant_conversation_photos',
]

// Runs one file's `up()` or `down()` on `client`, as the migration runner does (a schema class is
// built with the client of its transaction and runs once).
async function run(client: TransactionClientContract, file: string, direction: 'up' | 'down') {
  const { default: Schema } = await import(`#database/migrations/${file}`)
  const migration = new Schema(client, file, false)
  await (direction === 'up' ? migration.execUp() : migration.execDown())
}

// What the catalogue says about the objects of this part, read on `client`.
async function shape(client: TransactionClientContract) {
  const constraints = await client.rawQuery(
    `SELECT conname, convalidated, pg_get_constraintdef(oid) AS definition
       FROM pg_constraint
      WHERE conname IN (${CONSTRAINTS.map(() => '?').join(', ')})`,
    CONSTRAINTS
  )
  const tables = await lines(
    client,
    `SELECT relname AS line FROM pg_class
      WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND relname = ?`,
    ['conversation_photos']
  )
  const grants: string[] = []
  if (tables.length > 0) {
    for (const role of await existingRoles(client)) {
      const granted = await privilegesOf(client, role)
      grants.push(`${role}: ${granted.join(' ')}`)
    }
  }
  return {
    tables,
    columns: await columnLines(client),
    constraints: Object.fromEntries(
      (constraints.rows as { conname: string; convalidated: boolean; definition: string }[]).map(
        (row) => [row.conname, `${row.convalidated ? 'valid' : 'not valid'} ${row.definition}`]
      )
    ),
    indexes: await lines(
      client,
      `SELECT indexname AS line FROM pg_indexes WHERE tablename = 'conversation_photos'`
    ),
    grants,
  }
}

// The shape of the database with this part's files applied, as `shape` reads it.
function assertShape(assert: Assert, found: Awaited<ReturnType<typeof shape>>, roles: string[]) {
  assert.deepEqual(found.tables, ['conversation_photos'], 'the table exists')
  assert.deepEqual(found.columns, COLUMNS_AFTER_UP, 'the columns exist, as 04a has them')
  assert.sameMembers(Object.keys(found.constraints), CONSTRAINTS, 'the constraints exist')
  for (const [name, definition] of Object.entries(found.constraints)) {
    assert.isTrue(definition.startsWith('valid '), `${name} is validated`)
  }
  assert.include(found.constraints.media_assets_kind_check, "'chat_image'::text")
  assert.include(found.constraints.conversation_messages_message_check, 'photo_count')
  assert.include(
    found.constraints.conversation_photos_message_fkey,
    'FOREIGN KEY (message_id, conversation_id) REFERENCES conversation_messages(id, conversation_id)'
  )
  assert.deepEqual(found.indexes, [
    'conversation_photos_conversation_idx',
    'conversation_photos_pkey',
    'conversation_photos_position_key',
  ])
  const expected: string[] = []
  if (roles.includes('dripnepal_app')) expected.push('dripnepal_app: SELECT INSERT UPDATE DELETE')
  if (roles.includes('dripnepal_readonly')) expected.push('dripnepal_readonly: SELECT')
  assert.sameMembers(found.grants, expected, 'the grants')
}

// A user and a shop on `client`, which is the migrator's: the rows of the app role's transaction
// are not visible to it.
async function shopOn(client: TransactionClientContract) {
  const [owner] = await client
    .table('users')
    .insert({
      email: `owner-${next()}@example.com`,
      full_name: 'Sita Shrestha',
      password_hash: 'x',
    })
    .returning('id')
  const [shop] = await client
    .table('shops')
    .insert(shopValues(owner.id as string))
    .returning('id')
  return { userId: owner.id as string, shopId: shop.id as string }
}

test.group('T-SHOP-124 migrations run down and up', () => {
  test('T-SHOP-124 the six files run down and up again', async ({ assert }) => {
    // As the migrator, in a transaction that is rolled back whatever happens: the tests run as
    // `dripnepal_app`, which may not alter tables, and nothing here may outlive the test.
    const migrator = await db.connection(MIGRATOR_CONNECTION).transaction()
    try {
      // "Empty": no chat photo, and no message without text. A suite that commits (the
      // concurrency suite) may have left some, and `down()` refuses them, as the next tests show.
      await migrator.rawQuery(`DELETE FROM conversation_photos`)
      await migrator.rawQuery(`DELETE FROM media_assets WHERE kind = 'chat_image'`)
      await migrator.rawQuery(
        `DELETE FROM conversation_messages WHERE kind = 'message' AND body IS NULL`
      )

      const roles = await existingRoles(migrator)
      const before = await shape(migrator)
      assertShape(assert, before, roles)

      for (const file of [...MIGRATIONS].reverse()) await run(migrator, file, 'down')
      const down = await shape(migrator)
      assert.deepEqual(down.tables, [], 'down drops the table')
      assert.deepEqual(
        down.columns,
        ['media_assets.uploaded_by: uuid, not null, default none'],
        'down drops the columns and makes the uploader required again'
      )
      assert.sameMembers(
        Object.keys(down.constraints),
        [
          'conversation_messages_message_check',
          'media_assets_kind_check',
          'media_assets_ready_check',
        ],
        'down drops the constraints of this part and restores the three old ones'
      )
      assert.notInclude(down.constraints.media_assets_kind_check, 'chat_image')
      assert.notInclude(down.constraints.media_assets_ready_check, 'chat_image')
      assert.notInclude(down.constraints.conversation_messages_message_check, 'photo_count')
      assert.deepEqual(down.indexes, [], 'down drops the indexes')

      for (const file of MIGRATIONS) await run(migrator, file, 'up')
      const up = await shape(migrator)
      assertShape(assert, up, roles)
      assert.deepEqual(up, before, 'up after down gives the shape it started with')
    } finally {
      await migrator.rollback()
    }
  })

  test('T-SHOP-124 down of the media file refuses while a chat image exists', async ({
    assert,
  }) => {
    const migrator = await db.connection(MIGRATOR_CONNECTION).transaction()
    try {
      const { userId, shopId } = await shopOn(migrator)
      // The chat image of a signed-in user, which has an uploader: only the old kind list refuses
      // it, and that stops the file and rolls it back.
      await migrator.table('media_assets').insert(chatImageValues(shopId, { uploaded_by: userId }))

      const error = await run(migrator, ALTER_MEDIA, 'down').then(
        () => null,
        (e: { code?: string; message: string }) => e
      )
      assert.isNotNull(error, 'down was accepted')
      assert.equal(error!.code, '23514', error!.message)
      // The SQL text is in the message too, so the sentence of PostgreSQL is matched.
      assert.match(
        error!.message,
        /check constraint "media_assets_kind_check" of relation "media_assets" is violated by some row/
      )
    } finally {
      await migrator.rollback()
    }
  })

  test('T-SHOP-124 down of the messages file refuses while a message without text exists', async ({
    assert,
  }) => {
    const migrator = await db.connection(MIGRATOR_CONNECTION).transaction()
    try {
      const { userId, shopId } = await shopOn(migrator)
      const [chat] = await migrator
        .table('conversations')
        .insert(conversationValues(shopId, userId))
        .returning('id')
      await migrator
        .table('conversation_messages')
        .insert(
          messageValues(
            { id: chat.id as string, shopId, customerUserId: userId },
            { body: null, photo_count: 1 }
          )
        )

      const error = await run(migrator, ALTER_MESSAGES, 'down').then(
        () => null,
        (e: { code?: string; message: string }) => e
      )
      assert.isNotNull(error, 'down was accepted')
      assert.equal(error!.code, '23514', error!.message)
      assert.match(
        error!.message,
        /check constraint "conversation_messages_message_check" of relation "conversation_messages" is violated by some row/
      )
    } finally {
      await migrator.rollback()
    }
  })

  test('T-SHOP-124 down of the table file refuses while a photo row exists', async ({ assert }) => {
    const migrator = await db.connection(MIGRATOR_CONNECTION).transaction()
    try {
      const { userId, shopId } = await shopOn(migrator)
      const [chat] = await migrator
        .table('conversations')
        .insert(conversationValues(shopId, userId))
        .returning('id')
      const [image] = await migrator
        .table('media_assets')
        .insert(chatImageValues(shopId))
        .returning('id')
      await migrator
        .table('conversation_photos')
        .insert(conversationPhotoValues({ id: chat.id as string, shopId }, image.id as string))

      const error = await run(migrator, CREATE_PHOTOS, 'down').then(
        () => null,
        (e: { code?: string; message: string }) => e
      )
      assert.isNotNull(error, 'down was accepted')
      // The exception that the file raises, not a constraint: P0001, `raise_exception`.
      assert.equal(error!.code, 'P0001', error!.message)
    } finally {
      await migrator.rollback()
    }
  })
})
