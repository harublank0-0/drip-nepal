import { BaseSchema } from '@adonisjs/lucid/schema'

// Validates the check the location pin's column came with (docs/09 §8.5); VALIDATE
// scans without blocking writes.
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(
      String.raw`ALTER TABLE user_addresses VALIDATE CONSTRAINT user_addresses_location_pin_enc_check`
    )
  }

  async down() {
    // A validated constraint cannot be made NOT VALID again; the first file's down drops it.
  }
}
