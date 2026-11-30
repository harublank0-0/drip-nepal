import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * Validates the `order_events_actor_check` that the previous file added NOT
 * VALID with the guest's `customer` event (docs/09 §8.5, docs/04 §20.2.4: a NOT
 * VALID constraint and its VALIDATE are never in the same file). VALIDATE scans
 * without blocking writes.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(
      String.raw`ALTER TABLE order_events VALIDATE CONSTRAINT order_events_actor_check`
    )
  }

  async down() {
    // A validated constraint cannot be made NOT VALID again; the previous file's down replaces it.
  }
}
