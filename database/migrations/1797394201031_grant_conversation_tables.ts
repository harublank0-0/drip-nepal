import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * Chat part C2: the grants of the two chat tables (docs/07 §4.10, docs/09
 * §8.3). No default privileges exist, so each later table gets its grants in
 * its own `grant_*` file. Neither table is append-only at the database level
 * (docs/04 §2.12; docs/04a §14.4, §14.5): the purge of chat part C6 deletes a
 * conversation with its messages.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dripnepal_app') THEN
          GRANT SELECT, INSERT, UPDATE, DELETE ON conversations, conversation_messages
            TO dripnepal_app;
        END IF;
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dripnepal_readonly') THEN
          GRANT SELECT ON conversations, conversation_messages TO dripnepal_readonly;
        END IF;
      END $$
    `)
  }

  async down() {
    this.schema.raw(String.raw`
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dripnepal_app') THEN
          REVOKE ALL ON conversations, conversation_messages FROM dripnepal_app;
        END IF;
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dripnepal_readonly') THEN
          REVOKE ALL ON conversations, conversation_messages FROM dripnepal_readonly;
        END IF;
      END $$
    `)
  }
}
