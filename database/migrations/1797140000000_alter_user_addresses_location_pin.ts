import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * The delivery location pin of a saved address (docs/04a §5.5): the point the
 * customer's phone gave for "Use my current location", with its accuracy,
 * encrypted like the rest of the address. Optional, so no default and no
 * rewrite; the ciphertext check is added NOT VALID and validated by a later
 * file (docs/09 §8.5).
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      ALTER TABLE user_addresses
        ADD COLUMN location_pin_enc text,
        ADD CONSTRAINT user_addresses_location_pin_enc_check CHECK (location_pin_enc ~ '^v[0-9]+\.[A-Za-z0-9_-]{1,32}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$') NOT VALID
    `)
  }

  async down() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`ALTER TABLE user_addresses DROP COLUMN location_pin_enc`)
  }
}
