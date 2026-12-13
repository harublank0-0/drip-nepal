import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * An order's address snapshot may hold the delivery location pin as
 * `location_pin_enc` (docs/04a §11.1), ciphertext as every encrypted member is
 * (INV-25). Added NOT VALID and validated by a later file (docs/09 §8.5).
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      ALTER TABLE orders
        ADD CONSTRAINT orders_shipping_address_location_pin_check CHECK (
          (shipping_address ->> 'location_pin_enc') IS NULL
          OR (shipping_address ->> 'location_pin_enc') ~ '^v[0-9]+\.[A-Za-z0-9_-]{1,32}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$')
        NOT VALID
    `)
  }

  async down() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(
      String.raw`ALTER TABLE orders DROP CONSTRAINT orders_shipping_address_location_pin_check`
    )
  }
}
