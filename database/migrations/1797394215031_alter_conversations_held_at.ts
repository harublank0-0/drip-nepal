import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * Chat part C6 (docs/04a §14.4): `conversations.held_at`, a hold. While it is
 * set, nothing deletes the conversation by age. No screen or operation sets it.
 *
 * The column is nullable with no default, which PostgreSQL adds without
 * rewriting the table, so the previous release goes on inserting conversations
 * beside the new one (docs/09 §8.5).
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`ALTER TABLE conversations ADD COLUMN held_at timestamptz`)
  }

  async down() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`ALTER TABLE conversations DROP COLUMN held_at`)
  }
}
