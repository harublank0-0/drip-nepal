import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * A shop's own storefront (docs/04a §6.1; 01 FR-SHOP-016, proposed): when it was
 * published, null while it is a draft, and whether the marketplace lists it. A
 * new shop starts as a draft and unlisted. A shop approved before this file was
 * public and listed, so it stays both: the update sets that once, on the few
 * rows `shops` has. The check is added NOT VALID and validated by the next file
 * (docs/09 §8.5).
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      ALTER TABLE shops
        ADD COLUMN storefront_published_at timestamptz,
        ADD COLUMN marketplace_listed boolean NOT NULL DEFAULT false,
        ADD CONSTRAINT shops_storefront_published_check
          CHECK (storefront_published_at IS NULL OR approved_at IS NOT NULL) NOT VALID
    `)
    this.schema.raw(String.raw`
      UPDATE shops
         SET storefront_published_at = approved_at, marketplace_listed = true
       WHERE approved_at IS NOT NULL
    `)
  }

  async down() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      ALTER TABLE shops
        DROP COLUMN storefront_published_at,
        DROP COLUMN marketplace_listed
    `)
  }
}
