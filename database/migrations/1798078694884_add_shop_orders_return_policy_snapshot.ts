import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * The shop's return terms as they were when the order was placed (docs/04a
 * §11.2; 01 REG-07): `placeOrder` copies `shops.return_policy_text`, which the
 * shop may change at any time.
 *
 * Null means an order placed before this file, whose terms nobody kept: they
 * are not filled in from today's text, which would be a guess (docs/04a). So
 * no default and no rewrite; the check is added NOT VALID and validated by
 * the next file (docs/09 §8.5). `shop_orders_guard` is not changed: the column
 * is written at insert and is not on its update allowlist.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      ALTER TABLE shop_orders
        ADD COLUMN return_policy_snapshot text,
        ADD CONSTRAINT shop_orders_return_policy_snapshot_check
          CHECK (char_length(return_policy_snapshot) BETWEEN 1 AND 5000) NOT VALID
    `)
  }

  async down() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`ALTER TABLE shop_orders DROP COLUMN return_policy_snapshot`)
  }
}
