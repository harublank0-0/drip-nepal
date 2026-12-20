import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * Chat part C5 (docs/04a §14.5): a message may carry up to 5 photos, with or
 * without text.
 *
 * - `photo_count` is how many photos Send put in the message, 0 to 5. It lets
 *   the CHECK accept a message without text, gives the lists their "Photo"
 *   without another table, and, against the photos still held, says how many
 *   were removed by hand. Only a text message has photos: an item card has 0
 *   (`conversation_messages_photo_count_check`).
 * - `conversation_messages_message_check` is the same CHECK with one change:
 *   the body may be null when `photo_count` is above 0, and a body that is
 *   there is still 1 to 2,000 characters.
 *
 * The column has a constant default, so the previous release goes on inserting
 * messages beside the new one: its rows have 0 photos and a body, which both
 * CHECKs accept. A CHECK whose terms change is dropped and added NOT VALID in
 * one file and validated in a later one (docs/09 §8.5): the new
 * `message_check` is added under a new name and swapped in under the old one,
 * and the next file validates both CHECKs alone.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      ALTER TABLE conversation_messages
        ADD COLUMN photo_count smallint NOT NULL DEFAULT 0,
        ADD CONSTRAINT conversation_messages_photo_count_check
          CHECK (photo_count BETWEEN 0 AND 5 AND (kind = 'message' OR photo_count = 0)) NOT VALID,
        ADD CONSTRAINT conversation_messages_message_check_next CHECK (kind <> 'message' OR (
          (body IS NOT NULL OR photo_count > 0)
          AND (body IS NULL OR char_length(body) BETWEEN 1 AND 2000)
          AND product_id IS NULL AND shop_order_id IS NULL AND client_message_id IS NOT NULL))
          NOT VALID
    `)
    this.schema.raw(String.raw`
      ALTER TABLE conversation_messages DROP CONSTRAINT conversation_messages_message_check
    `)
    this.schema.raw(String.raw`
      ALTER TABLE conversation_messages RENAME CONSTRAINT conversation_messages_message_check_next
        TO conversation_messages_message_check
    `)
  }

  /*
   * Restores the text-only CHECK. It works only while every message has its
   * text: the old CHECK refuses one without, which rolls the whole file back.
   * The photos' own table is dropped by the file that created it, which runs
   * down first.
   */
  async down() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      ALTER TABLE conversation_messages
        DROP CONSTRAINT conversation_messages_photo_count_check,
        DROP CONSTRAINT conversation_messages_message_check,
        ADD CONSTRAINT conversation_messages_message_check CHECK (kind <> 'message' OR (
          body IS NOT NULL AND char_length(body) BETWEEN 1 AND 2000
          AND product_id IS NULL AND shop_order_id IS NULL AND client_message_id IS NOT NULL))
    `)
    this.schema.raw(String.raw`ALTER TABLE conversation_messages DROP COLUMN photo_count`)
  }
}
