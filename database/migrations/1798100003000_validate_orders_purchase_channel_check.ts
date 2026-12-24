import { BaseSchema } from '@adonisjs/lucid/schema'

// Validates `orders_purchase_channel_check`, added NOT VALID by the file before (docs/04 §20.2.4).
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(
      String.raw`ALTER TABLE orders VALIDATE CONSTRAINT orders_purchase_channel_check`
    )
  }

  // Nothing to undo: the file before drops the constraint with its column.
  async down() {}
}
