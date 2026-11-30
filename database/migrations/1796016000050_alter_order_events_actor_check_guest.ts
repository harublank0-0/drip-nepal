import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * R1-S part 4f-ii (docs/04a §11.4): a guest's order has no account, so its
 * `order.placed` and `shop_order.placed` events are by the actor `customer` with
 * no `actor_user_id`, as `audit_logs_actor_check` already allows for the audit
 * row. `order_events_actor_check` was `(actor_type IN ('customer', 'shop_member',
 * 'platform_staff')) = (actor_user_id IS NOT NULL)`. It now says: a shop member
 * and platform staff have a user, the system and a provider have none, and a
 * customer may or may not.
 * Loosening a CHECK (docs/09 §8.5): the new constraint is added NOT VALID under a
 * `_next` name, the old one dropped and the new one renamed here; the next file
 * validates it alone.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      ALTER TABLE order_events
        ADD CONSTRAINT order_events_actor_check_next CHECK (
          (actor_type IN ('shop_member', 'platform_staff') AND actor_user_id IS NOT NULL)
          OR (actor_type IN ('system', 'provider') AND actor_user_id IS NULL)
          OR actor_type = 'customer')
        NOT VALID
    `)
    this.schema.raw(String.raw`ALTER TABLE order_events DROP CONSTRAINT order_events_actor_check`)
    this.schema.raw(String.raw`
      ALTER TABLE order_events
        RENAME CONSTRAINT order_events_actor_check_next TO order_events_actor_check
    `)
  }

  /*
   * Restores the previous rule. It works only while no guest event exists: the
   * restored CHECK is validated, so a `customer` event with no user makes it
   * fail and rolls the whole file back.
   */
  async down() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      ALTER TABLE order_events
        DROP CONSTRAINT order_events_actor_check,
        ADD CONSTRAINT order_events_actor_check
          CHECK ((actor_type IN ('customer', 'shop_member', 'platform_staff')) = (actor_user_id IS NOT NULL))
    `)
  }
}
