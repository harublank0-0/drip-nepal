import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * Chat part C5 (docs/04a §7.13): the index of the daily clean-up of chat
 * photos, which reads the rows whose `delete_after` has passed, oldest first.
 * It is partial, since every other kind has a null `delete_after` and a
 * deleted row needs no second look. In a file of its own with the transaction
 * off, as the rule is for every index of an existing table (docs/09 §8.3): the
 * first statement drops what an interrupted build may have left `INVALID`.
 */
export default class extends BaseSchema {
  static disableTransactions = true

  async up() {
    this.schema.raw(String.raw`DROP INDEX CONCURRENTLY IF EXISTS media_assets_delete_after_idx`)
    this.schema.raw(String.raw`
      CREATE INDEX CONCURRENTLY media_assets_delete_after_idx
        ON media_assets (delete_after)
        WHERE delete_after IS NOT NULL AND status <> 'deleted'
    `)
  }

  async down() {
    this.schema.raw(String.raw`DROP INDEX CONCURRENTLY IF EXISTS media_assets_delete_after_idx`)
  }
}
