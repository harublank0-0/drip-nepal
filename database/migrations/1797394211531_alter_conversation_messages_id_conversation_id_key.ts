import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * Chat part C5 (docs/04a §14.5): the unique index that the previous file built
 * becomes the constraint `conversation_messages_id_conversation_id_key`, the
 * target of `conversation_photos_message_fkey` (docs/04a §14.10), named as
 * `product_variants_id_product_id_key` is (docs/04 §2.5, §2.14).
 * `ADD CONSTRAINT … UNIQUE USING INDEX` scans nothing: it takes the index as it
 * is, under a brief lock, and gives it the constraint's name, which is the
 * index's own.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      ALTER TABLE conversation_messages
        ADD CONSTRAINT conversation_messages_id_conversation_id_key
          UNIQUE USING INDEX conversation_messages_id_conversation_id_key
    `)
  }

  /*
   * Drops the constraint and the index it holds. It works only after
   * `conversation_photos` is gone, whose foreign key needs it, as the order of
   * the files makes it.
   */
  async down() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      ALTER TABLE conversation_messages
        DROP CONSTRAINT conversation_messages_id_conversation_id_key
    `)
  }
}
