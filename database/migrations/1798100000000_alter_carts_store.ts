import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * The store a cart belongs to (docs/04a §10.1; 01 FR-SHOP-016, proposed; 12 §9
 * store part S2): null for the marketplace's cart, which every cart before this
 * file is. The foreign key is added NOT VALID and validated by the next file
 * (docs/09 §8.5).
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      ALTER TABLE carts
        ADD COLUMN shop_id uuid,
        ADD CONSTRAINT carts_shop_fkey FOREIGN KEY (shop_id)
          REFERENCES shops (id) ON DELETE RESTRICT NOT VALID
    `)
  }

  async down() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`ALTER TABLE carts DROP COLUMN shop_id`)
  }
}
