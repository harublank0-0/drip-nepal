import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * Chat part C3 (docs/04a §14.5): a guest has no user, so the author of a
 * customer's message may be null. `conversation_messages_author_check` keeps
 * the shop's side strict: a message by the shop always has its author, the
 * member who answered. Every existing row has an author, so the CHECK is added
 * NOT VALID and the next file validates it (docs/09 §8.5).
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      ALTER TABLE conversation_messages
        ALTER COLUMN author_user_id DROP NOT NULL,
        ADD CONSTRAINT conversation_messages_author_check
          CHECK (author_side = 'customer' OR author_user_id IS NOT NULL) NOT VALID
    `)
  }

  /*
   * Restores the signed-in-only column. It works only while no message
   * without an author exists: `SET NOT NULL` fails on one, which rolls the
   * whole file back.
   */
  async down() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      ALTER TABLE conversation_messages
        DROP CONSTRAINT conversation_messages_author_check,
        ALTER COLUMN author_user_id SET NOT NULL
    `)
  }
}
