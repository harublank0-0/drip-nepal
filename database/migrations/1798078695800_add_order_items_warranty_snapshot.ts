import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * The product's warranty terms as they were when the order was placed
 * (docs/04a §11.3; 01 REG-07): `placeOrder` copies `products.warranty_text`,
 * which the shop may change at any time.
 *
 * Null means an order placed before this file, whose terms nobody kept: they
 * are not filled in from today's text, which would be a guess (docs/04a). So
 * no default and no rewrite; the check is added NOT VALID and validated by
 * the next file (docs/09 §8.5). `order_items_guard` is not changed: the column
 * is written at insert and is not on its update allowlist.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      ALTER TABLE order_items
        ADD COLUMN warranty_snapshot text,
        ADD CONSTRAINT order_items_warranty_snapshot_check
          CHECK (char_length(warranty_snapshot) BETWEEN 1 AND 1000) NOT VALID
    `)
  }

  async down() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`ALTER TABLE order_items DROP COLUMN warranty_snapshot`)
  }
}
