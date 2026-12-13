import { BaseSchema } from '@adonisjs/lucid/schema'

// Validates the branch coordinates check (docs/09 §8.5); VALIDATE scans without blocking writes.
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(
      String.raw`ALTER TABLE logistics_branches VALIDATE CONSTRAINT logistics_branches_coordinates_check`
    )
  }

  async down() {
    // A validated constraint cannot be made NOT VALID again; the earlier file's down drops it.
  }
}
