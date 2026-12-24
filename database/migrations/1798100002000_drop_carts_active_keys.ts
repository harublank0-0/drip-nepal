import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * Drops the two indexes that allowed an owner one active cart in all, which the
 * two files before replace (docs/04a §10.1). A release that still names them in
 * `ON CONFLICT` could not add to a cart after this file; there is none, since the
 * first production deploy has not happened (docs/04 §20.2.4).
 *
 * `down` builds them again, which fails while an owner has carts in two stores. Each build drops
 * the index a failed one left first: it is invalid, but PostgreSQL still refuses the rows it would.
 */
export default class extends BaseSchema {
  static disableTransactions = true

  async up() {
    this.schema.raw(String.raw`DROP INDEX CONCURRENTLY IF EXISTS carts_active_user_key`)
    this.schema.raw(String.raw`DROP INDEX CONCURRENTLY IF EXISTS carts_active_guest_key`)
  }

  async down() {
    this.schema.raw(String.raw`DROP INDEX CONCURRENTLY IF EXISTS carts_active_user_key`)
    this.schema.raw(String.raw`
      CREATE UNIQUE INDEX CONCURRENTLY carts_active_user_key
        ON carts (user_id) WHERE status = 'active'
    `)
    this.schema.raw(String.raw`DROP INDEX CONCURRENTLY IF EXISTS carts_active_guest_key`)
    this.schema.raw(String.raw`
      CREATE UNIQUE INDEX CONCURRENTLY carts_active_guest_key
        ON carts (guest_token_hash) WHERE status = 'active'
    `)
  }
}
