import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * How few units left of a size a shop calls running low (docs/04a §6.1; 01 FR-INV-004): 2 until the
 * shop chooses, which is what every shop had. The check is added NOT VALID and validated by the next
 * file (docs/09 §8.5).
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      ALTER TABLE shops
        ADD COLUMN low_stock_threshold integer NOT NULL DEFAULT 2,
        ADD CONSTRAINT shops_low_stock_threshold_check
          CHECK (low_stock_threshold BETWEEN 0 AND 1000) NOT VALID
    `)
  }

  async down() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`ALTER TABLE shops DROP COLUMN low_stock_threshold`)
  }
}
