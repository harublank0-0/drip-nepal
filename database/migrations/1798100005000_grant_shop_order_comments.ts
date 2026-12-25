import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * The vendor workspace's part V4b: the grants of `shop_order_comments` (docs/07 §4.10, docs/09
 * §8.3). No default privileges exist, so each later table gets its grants in its own `grant_*`
 * file. `dripnepal_app` reads, adds and records how a post went; a comment is never deleted.
 * `dripnepal_readonly` gets nothing: a comment is free text that may hold a phone number, and
 * it is the shop's own (docs/07 §5.2).
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dripnepal_app') THEN
          GRANT SELECT, INSERT, UPDATE ON shop_order_comments TO dripnepal_app;
        END IF;
      END $$
    `)
  }

  async down() {
    this.schema.raw(String.raw`
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dripnepal_app') THEN
          REVOKE ALL ON shop_order_comments FROM dripnepal_app;
        END IF;
      END $$
    `)
  }
}
