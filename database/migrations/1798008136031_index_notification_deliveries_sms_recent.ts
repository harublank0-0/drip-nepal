import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * The texts of the last 24 hours, which `notifications.send_sms` counts for its
 * two limits before each send (docs/04a §14.3).
 *
 * Built in a file of its own with the transaction off, as the rule is for every
 * index of an existing table (docs/09 §8.3): the first statement drops what an
 * interrupted build may have left `INVALID`.
 */
export default class extends BaseSchema {
  static disableTransactions = true

  async up() {
    this.schema.raw(
      String.raw`DROP INDEX CONCURRENTLY IF EXISTS notification_deliveries_sms_recent_idx`
    )
    this.schema.raw(String.raw`
      CREATE INDEX CONCURRENTLY notification_deliveries_sms_recent_idx
        ON notification_deliveries (created_at) WHERE channel = 'sms'
    `)
  }

  async down() {
    this.schema.raw(
      String.raw`DROP INDEX CONCURRENTLY IF EXISTS notification_deliveries_sms_recent_idx`
    )
  }
}
