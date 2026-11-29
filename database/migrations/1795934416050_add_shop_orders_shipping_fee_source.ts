import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * R1-S part 4d-i (docs/12 §9, docs/00 A-61, docs/04a §11.2):
 * `shop_orders.shipping_fee_source` says what priced the shop order's
 * delivery fee. `courier_rate` is Nepal Can Move's live rate; `zone_rate` is
 * the shop's zone rate (the A-61 fallback, or a shop without a courier
 * account).
 *
 * The column is NOT NULL with no default: `placeOrder` states the source on
 * every insert. The constant default exists only to fill the rows that exist
 * (their fee came from the zone rate, the only source before this file) and
 * is dropped in the same file. `shop_orders_guard` is not changed: the
 * column is written at insert and is not on its update allowlist.
 *
 * The CHECK list is written as a literal; `SHIPPING_FEE_SOURCES` in
 * `app/modules/orders/domain/shipping_fee_source.ts` must equal it
 * (T-ARCH-011, docs/09 §8.2).
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)

    this.schema.raw(
      String.raw`ALTER TABLE shop_orders ADD COLUMN shipping_fee_source text NOT NULL DEFAULT 'zone_rate'`
    )
    this.schema.raw(
      String.raw`ALTER TABLE shop_orders ALTER COLUMN shipping_fee_source DROP DEFAULT`
    )
    this.schema.raw(String.raw`
      ALTER TABLE shop_orders
        ADD CONSTRAINT shop_orders_shipping_fee_source_check
          CHECK (shipping_fee_source IN ('courier_rate', 'zone_rate'))
    `)
  }

  async down() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)

    this.schema.raw(
      String.raw`ALTER TABLE shop_orders DROP CONSTRAINT shop_orders_shipping_fee_source_check`
    )
    this.schema.raw(String.raw`ALTER TABLE shop_orders DROP COLUMN shipping_fee_source`)
  }
}
