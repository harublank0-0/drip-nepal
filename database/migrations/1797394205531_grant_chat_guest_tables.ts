import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * Chat part C3: the grants of the two guest tables (docs/07 §4.10, docs/09
 * §8.3). No default privileges exist, so each later table gets its grants in
 * its own `grant_*` file, as the chat tables of part C2 did. Neither table is
 * append-only (docs/04 §2.12): a visitor's `last_seen_at`, `verified_email` and
 * a code's `attempts` and `consumed_at` change, and the purge of chat part C6
 * deletes both.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dripnepal_app') THEN
          GRANT SELECT, INSERT, UPDATE, DELETE ON chat_visitors, chat_email_codes
            TO dripnepal_app;
        END IF;
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dripnepal_readonly') THEN
          GRANT SELECT ON chat_visitors, chat_email_codes TO dripnepal_readonly;
        END IF;
      END $$
    `)
  }

  async down() {
    this.schema.raw(String.raw`
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dripnepal_app') THEN
          REVOKE ALL ON chat_visitors, chat_email_codes FROM dripnepal_app;
        END IF;
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dripnepal_readonly') THEN
          REVOKE ALL ON chat_visitors, chat_email_codes FROM dripnepal_readonly;
        END IF;
      END $$
    `)
  }
}
