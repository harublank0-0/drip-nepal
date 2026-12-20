import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * Chat part C5: the grants of `conversation_photos` (docs/07 §4.10, docs/09
 * §8.3). No default privileges exist, so each later table gets its grants in
 * its own `grant_*` file. They are those of `conversation_messages`: the app
 * role reads and writes the table, and the read-only role reads it. The table
 * is not append-only (docs/04 §2.12): Send sets `message_id` and `position`
 * of a photo, and a deleted conversation deletes its rows. A row names no
 * object key and no address; the keys follow from the IDs.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dripnepal_app') THEN
          GRANT SELECT, INSERT, UPDATE, DELETE ON conversation_photos TO dripnepal_app;
        END IF;
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dripnepal_readonly') THEN
          GRANT SELECT ON conversation_photos TO dripnepal_readonly;
        END IF;
      END $$
    `)
  }

  async down() {
    this.schema.raw(String.raw`
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dripnepal_app') THEN
          REVOKE ALL ON conversation_photos FROM dripnepal_app;
        END IF;
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dripnepal_readonly') THEN
          REVOKE ALL ON conversation_photos FROM dripnepal_readonly;
        END IF;
      END $$
    `)
  }
}
