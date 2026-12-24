import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * Where an order was bought (docs/04a §11.1; 01 FR-SHOP-016, proposed): in a
 * store's own checkout or in the marketplace's. Null is an order placed before
 * this was recorded, which stays unknown: nothing is filled in. `orders_guard`
 * is not changed: the column is not among those it lets change, so the channel
 * is fixed when the order is placed. The check is validated by the next file
 * (docs/09 §8.5).
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      ALTER TABLE orders
        ADD COLUMN purchase_channel text,
        ADD CONSTRAINT orders_purchase_channel_check
          CHECK (purchase_channel IN ('storefront', 'marketplace')) NOT VALID
    `)
  }

  async down() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`ALTER TABLE orders DROP COLUMN purchase_channel`)
  }
}
