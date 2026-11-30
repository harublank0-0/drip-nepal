import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * R1-S part 4f-ii (docs/06 §7.1, docs/04a §15.2): the idempotency key of a
 * guest's `placeOrder` is scoped by the cart cookie, since a guest has no user
 * ID. `idempotency_keys.actor_scope` may now also be `guest:` and 64 lowercase
 * hex characters, the SHA-256 of `idempotency_scope:` followed by the cart
 * token's hash (`guestActorScope`), a value derived from `carts.guest_token_hash`
 * but not equal to it.
 * Widening a CHECK (docs/09 §8.5): the new constraint is added NOT VALID under a
 * `_next` name, the old one dropped and the new one renamed here; the next file
 * validates it alone.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      ALTER TABLE idempotency_keys
        ADD CONSTRAINT idempotency_keys_actor_scope_check_next CHECK (actor_scope ~
          '^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|provider:[a-z]+|system|guest:[0-9a-f]{64})$')
        NOT VALID
    `)
    this.schema.raw(
      String.raw`ALTER TABLE idempotency_keys DROP CONSTRAINT idempotency_keys_actor_scope_check`
    )
    this.schema.raw(String.raw`
      ALTER TABLE idempotency_keys
        RENAME CONSTRAINT idempotency_keys_actor_scope_check_next TO idempotency_keys_actor_scope_check
    `)
  }

  /*
   * Restores the previous list. It works only while no guest key exists: the
   * restored CHECK is validated, so a `guest:` row makes it fail and rolls the
   * whole file back.
   */
  async down() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      ALTER TABLE idempotency_keys
        DROP CONSTRAINT idempotency_keys_actor_scope_check,
        ADD CONSTRAINT idempotency_keys_actor_scope_check CHECK (actor_scope ~
          '^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|provider:[a-z]+|system)$')
    `)
  }
}
