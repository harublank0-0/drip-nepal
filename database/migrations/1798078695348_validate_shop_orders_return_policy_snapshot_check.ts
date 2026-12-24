import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * Validates the CHECK of `shop_orders` that the previous file added NOT VALID
 * (docs/09 §8.5, docs/04 §20.2.4: a NOT VALID constraint and its VALIDATE are
 * never in the same file). VALIDATE scans without blocking writes.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      ALTER TABLE shop_orders VALIDATE CONSTRAINT shop_orders_return_policy_snapshot_check
    `)
  }

  async down() {
    // A validated constraint cannot be made NOT VALID again; the previous file's down drops it.
  }
}
