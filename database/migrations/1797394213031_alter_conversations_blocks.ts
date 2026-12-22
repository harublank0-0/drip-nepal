import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * Chat part C6 (docs/04a §14.4): a block and "Mark as unread", four columns of
 * `conversations`. `shop_blocked_at` and `customer_blocked_at` are when a side
 * blocked, null while it does not; `shop_block_follows_customer` is whether the
 * shop's block holds wherever this customer is known (docs/07 §4.6 "Whom a
 * shop's block follows"); `shop_marked_unread_at` is when a member marked the
 * conversation as unread.
 *
 * Every column is nullable or has a constant default, which PostgreSQL adds
 * without rewriting the table, so the previous release goes on inserting
 * conversations and moving them into accounts beside the new one (docs/09 §8.5).
 *
 * The CHECK keeps the two columns of a shop's block together: none follows a
 * customer without a block. It is added NOT VALID, and the next file validates
 * it (docs/09 §8.5). It cannot fail on an existing row: the columns are new, so
 * every row holds false.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      ALTER TABLE conversations
        ADD COLUMN shop_blocked_at timestamptz,
        ADD COLUMN shop_block_follows_customer boolean NOT NULL DEFAULT false,
        ADD COLUMN customer_blocked_at timestamptz,
        ADD COLUMN shop_marked_unread_at timestamptz,
        ADD CONSTRAINT conversations_shop_block_check
          CHECK (shop_blocked_at IS NOT NULL OR NOT shop_block_follows_customer) NOT VALID
    `)
  }

  async down() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      ALTER TABLE conversations
        DROP CONSTRAINT conversations_shop_block_check,
        DROP COLUMN shop_marked_unread_at,
        DROP COLUMN customer_blocked_at,
        DROP COLUMN shop_block_follows_customer,
        DROP COLUMN shop_blocked_at
    `)
  }
}
