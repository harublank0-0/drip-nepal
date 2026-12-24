import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * One active cart of a guest token in the marketplace and one in each store
 * (docs/04a §10.1), as the index of a user's carts in the file before.
 */
export default class extends BaseSchema {
  static disableTransactions = true

  async up() {
    this.schema.raw(String.raw`DROP INDEX CONCURRENTLY IF EXISTS carts_active_guest_store_key`)
    this.schema.raw(String.raw`
      CREATE UNIQUE INDEX CONCURRENTLY carts_active_guest_store_key
        ON carts (guest_token_hash, shop_id) NULLS NOT DISTINCT
        WHERE status = 'active' AND guest_token_hash IS NOT NULL
    `)
  }

  async down() {
    this.schema.raw(String.raw`DROP INDEX CONCURRENTLY IF EXISTS carts_active_guest_store_key`)
  }
}
