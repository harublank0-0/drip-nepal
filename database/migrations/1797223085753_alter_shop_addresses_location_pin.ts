import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * The location pin of a pickup address (docs/04a §6.6): where the courier
 * collects from, encrypted like the rest of the address. Optional, so no
 * default and no rewrite; the ciphertext check is added NOT VALID and
 * validated by the next file (docs/09 §8.5).
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      ALTER TABLE shop_addresses
        ADD COLUMN location_pin_enc text,
        ADD CONSTRAINT shop_addresses_location_pin_enc_check CHECK (location_pin_enc ~ '^v[0-9]+\.[A-Za-z0-9_-]{1,32}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$') NOT VALID
    `)
  }

  async down() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`ALTER TABLE shop_addresses DROP COLUMN location_pin_enc`)
  }
}
