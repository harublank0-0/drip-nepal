import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * The vendor workspace's part V4b (docs/04a §11.5): when the courier's comments on a parcel were
 * last read. The poll reads a moving parcel's again after 12 hours without one, so a comment that
 * neither a callback nor the account's newest ones told of is still found (docs/05 §6.3). A new
 * nullable column rewrites no row.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`ALTER TABLE shipments ADD COLUMN comments_read_at timestamptz`)
  }

  async down() {
    this.schema.raw(String.raw`ALTER TABLE shipments DROP COLUMN IF EXISTS comments_read_at`)
  }
}
