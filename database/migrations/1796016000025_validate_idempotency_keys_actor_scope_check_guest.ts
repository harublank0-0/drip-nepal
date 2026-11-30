import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * Validates the `idempotency_keys_actor_scope_check` that the previous file
 * added NOT VALID with the guest scope (docs/09 §8.5, docs/04 §20.2.4: a NOT
 * VALID constraint and its VALIDATE are never in the same file). VALIDATE scans
 * without blocking writes.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(
      String.raw`ALTER TABLE idempotency_keys VALIDATE CONSTRAINT idempotency_keys_actor_scope_check`
    )
  }

  async down() {
    // A validated constraint cannot be made NOT VALID again; the previous file's down replaces it.
  }
}
