import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * Order texts (docs/04a §14.3): `notification_deliveries` gains the channel
 * `sms` and the status `sending`, which a text holds between its hand-off to
 * the provider and the record of the result. Each value list is swapped as in
 * docs/09 §8.5: the new constraint is added NOT VALID here, and the next file
 * validates both alone.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      ALTER TABLE notification_deliveries
        ADD CONSTRAINT notification_deliveries_channel_check_next
          CHECK (channel IN ('email', 'sms')) NOT VALID,
        ADD CONSTRAINT notification_deliveries_status_check_next
          CHECK (status IN ('queued', 'sending', 'sent', 'failed')) NOT VALID
    `)
    this.schema.raw(String.raw`
      ALTER TABLE notification_deliveries
        DROP CONSTRAINT notification_deliveries_channel_check,
        DROP CONSTRAINT notification_deliveries_status_check
    `)
    this.schema.raw(String.raw`
      ALTER TABLE notification_deliveries
        RENAME CONSTRAINT notification_deliveries_channel_check_next
        TO notification_deliveries_channel_check
    `)
    this.schema.raw(String.raw`
      ALTER TABLE notification_deliveries
        RENAME CONSTRAINT notification_deliveries_status_check_next
        TO notification_deliveries_status_check
    `)
  }

  async down() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`DELETE FROM notification_deliveries WHERE channel = 'sms'`)
    this.schema.raw(String.raw`
      ALTER TABLE notification_deliveries
        DROP CONSTRAINT notification_deliveries_channel_check,
        DROP CONSTRAINT notification_deliveries_status_check,
        ADD CONSTRAINT notification_deliveries_channel_check CHECK (channel IN ('email')),
        ADD CONSTRAINT notification_deliveries_status_check
          CHECK (status IN ('queued', 'sent', 'failed'))
    `)
  }
}
