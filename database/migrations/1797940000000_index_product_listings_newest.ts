import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * The load test T-PERF-001 (docs/04a §7.12): the index of the newest-first listings that no
 * category or shop narrows, the home page's new arrivals, `/men` and `/women`. Without it each of
 * those pages read and sorted every listing to show 24, the largest use of the database in a rush.
 *
 * Built in a file of its own with the transaction off, as the rule is for every
 * index of an existing table (docs/09 §8.3): the first statement drops what an
 * interrupted build may have left `INVALID`.
 */
export default class extends BaseSchema {
  static disableTransactions = true

  async up() {
    this.schema.raw(String.raw`DROP INDEX CONCURRENTLY IF EXISTS product_listings_newest_idx`)
    this.schema.raw(String.raw`
      CREATE INDEX CONCURRENTLY product_listings_newest_idx
        ON product_listings (published_at DESC, product_id)
    `)
  }

  async down() {
    this.schema.raw(String.raw`DROP INDEX CONCURRENTLY IF EXISTS product_listings_newest_idx`)
  }
}
