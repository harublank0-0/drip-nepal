import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * Validates the two CHECKs that the previous file added NOT VALID to
 * `conversation_messages` (docs/09 §8.5, docs/04 §20.2.4: a NOT VALID
 * constraint and its VALIDATE are never in the same file). VALIDATE scans
 * without blocking writes.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      ALTER TABLE conversation_messages
        VALIDATE CONSTRAINT conversation_messages_photo_count_check,
        VALIDATE CONSTRAINT conversation_messages_message_check
    `)
  }

  async down() {
    // A validated constraint cannot be made NOT VALID again; the earlier file's down replaces them.
  }
}
