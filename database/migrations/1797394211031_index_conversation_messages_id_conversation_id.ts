import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * Chat part C5 (docs/04a §14.5): the key that a photo's message reference
 * points to. `conversation_photos_message_fkey` is the composite key
 * `(message_id, conversation_id)`, so a photo of one chat cannot sit in a
 * message of another chat, in the same shop or in another one (docs/04 §2.5:
 * every reference from one scoped row to another is a composite key). A
 * foreign key needs a unique key on `conversation_messages (id,
 * conversation_id)`, which the primary key `(id)` does not give.
 *
 * Built here as a unique index, in a file of its own with the transaction off,
 * as the rule is for every index of an existing table (docs/09 §8.3): the first
 * statement drops what an interrupted build may have left `INVALID`. The next
 * file makes it the named constraint of the other parents of this kind
 * (`product_variants_id_product_id_key`, docs/04 §2.5), with no scan.
 */
export default class extends BaseSchema {
  static disableTransactions = true

  async up() {
    this.schema.raw(
      String.raw`DROP INDEX CONCURRENTLY IF EXISTS conversation_messages_id_conversation_id_key`
    )
    this.schema.raw(String.raw`
      CREATE UNIQUE INDEX CONCURRENTLY conversation_messages_id_conversation_id_key
        ON conversation_messages (id, conversation_id)
    `)
  }

  async down() {
    this.schema.raw(
      String.raw`DROP INDEX CONCURRENTLY IF EXISTS conversation_messages_id_conversation_id_key`
    )
  }
}
