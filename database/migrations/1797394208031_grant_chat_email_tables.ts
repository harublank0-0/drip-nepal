import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * Chat part C4: the grants of the two tables of the reply emails (docs/07
 * §4.10, docs/09 §8.3). No default privileges exist, so each later table gets
 * its grants in its own `grant_*` file. `dripnepal_app` reads and writes both;
 * neither is append-only (docs/04 §2.12). `dripnepal_readonly` reads
 * `shop_chat_emails`, a row of two times, and nothing of
 * `chat_visitor_openings`, as nothing of `chat_visitors`: it says which browser
 * has opened which chat (docs/04a §14.8, §14.9).
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dripnepal_app') THEN
          GRANT SELECT, INSERT, UPDATE, DELETE ON chat_visitor_openings, shop_chat_emails
            TO dripnepal_app;
        END IF;
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dripnepal_readonly') THEN
          GRANT SELECT ON shop_chat_emails TO dripnepal_readonly;
        END IF;
      END $$
    `)
  }

  async down() {
    this.schema.raw(String.raw`
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dripnepal_app') THEN
          REVOKE ALL ON chat_visitor_openings, shop_chat_emails FROM dripnepal_app;
        END IF;
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dripnepal_readonly') THEN
          REVOKE ALL ON shop_chat_emails FROM dripnepal_readonly;
        END IF;
      END $$
    `)
  }
}
