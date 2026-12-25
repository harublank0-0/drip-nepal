import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * The cash on delivery collected in a period (docs/04a §12.1): the first page of the seller's
 * workspace sums it, and without this it would read every order the shop ever had. In a file of its
 * own with the transaction off (docs/09 §8.3).
 */
export default class extends BaseSchema {
  static disableTransactions = true

  async up() {
    this.schema.raw(String.raw`DROP INDEX CONCURRENTLY IF EXISTS payments_captured_cod_idx`)
    this.schema.raw(String.raw`
      CREATE INDEX CONCURRENTLY payments_captured_cod_idx
        ON payments (captured_at)
        WHERE method = 'cod' AND status = 'collected'
    `)
  }

  async down() {
    this.schema.raw(String.raw`DROP INDEX CONCURRENTLY IF EXISTS payments_captured_cod_idx`)
  }
}
