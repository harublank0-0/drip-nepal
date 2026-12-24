import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * One active cart of a user in the marketplace and one in each store (docs/04a
 * §10.1). `NULLS NOT DISTINCT` makes the marketplace's null `shop_id` count as one
 * value; the predicate leaves guest carts out, whose null `user_id` would count
 * as one user otherwise. In a file of its own with the transaction off
 * (docs/09 §8.3).
 */
export default class extends BaseSchema {
  static disableTransactions = true

  async up() {
    this.schema.raw(String.raw`DROP INDEX CONCURRENTLY IF EXISTS carts_active_user_store_key`)
    this.schema.raw(String.raw`
      CREATE UNIQUE INDEX CONCURRENTLY carts_active_user_store_key
        ON carts (user_id, shop_id) NULLS NOT DISTINCT
        WHERE status = 'active' AND user_id IS NOT NULL
    `)
  }

  async down() {
    this.schema.raw(String.raw`DROP INDEX CONCURRENTLY IF EXISTS carts_active_user_store_key`)
  }
}
