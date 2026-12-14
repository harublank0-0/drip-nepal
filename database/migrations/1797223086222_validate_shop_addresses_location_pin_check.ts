import { BaseSchema } from '@adonisjs/lucid/schema'

// Validates the pickup address's location pin check (docs/09 §8.5); VALIDATE scans
// without blocking writes.
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(
      String.raw`ALTER TABLE shop_addresses VALIDATE CONSTRAINT shop_addresses_location_pin_enc_check`
    )
  }

  async down() {
    // A validated constraint cannot be made NOT VALID again; the earlier file's down drops it.
  }
}
