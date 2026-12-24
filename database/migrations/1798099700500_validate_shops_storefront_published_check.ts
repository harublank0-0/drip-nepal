import { BaseSchema } from '@adonisjs/lucid/schema'

// Validates the storefront check of `shops` (docs/09 §8.5); VALIDATE scans
// without blocking writes.
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      ALTER TABLE shops VALIDATE CONSTRAINT shops_storefront_published_check
    `)
  }

  async down() {
    // A validated constraint cannot be made NOT VALID again; the earlier file's down drops it.
  }
}
