import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * R1-S part 4d-i (docs/12 §9, docs/00 A-60, docs/04a §11.1): `orders` takes a
 * guest's cash-on-delivery order, placed without an account.
 *
 * - `customer_user_id` becomes nullable: a guest order has no account.
 * - `contact_phone_hash` is the keyed blind index of the order's recipient
 *   phone, the phone of the `shipping_address` snapshot (the guest's own for a
 *   guest order) (`HMAC-SHA256(BLIND_INDEX_KEY, 'phone:' || e164)`, 32 bytes,
 *   as `users.phone_hash`, docs/04 §2.9), so a key rotation can recompute it
 *   from the order alone. It serves the per-phone COD limit of A-60 through
 *   `orders_cod_open_phone_idx`. `placeOrder` (part 4f) writes it; nothing
 *   writes it yet.
 * - `orders_customer_check`: an order has an account, or a guest's phone hash,
 *   or has been redacted at the end of retention (which nulls the recipient
 *   phone and the hash together, docs/04 §19.3).
 * - `orders_recipient_present_check` now also applies to a guest without an
 *   email: while the order holds its email or its phone hash, the recipient
 *   name and phone are required.
 * - `orders_guard` also lets `contact_phone_hash` change, which the retention
 *   redaction nulls; every other column stays written once.
 *
 * `orders_id_customer_user_id_key`, `orders_customer_fkey` and
 * `orders_cod_open_idx` stay as they are. NULLs are distinct in the unique
 * key, so the composite foreign keys of `return_requests` and `support_cases`
 * cannot point at a guest order; that is intended for R1-S, where returns and
 * cases of a guest order are handled by hand.
 *
 * Why the constraints are added validated and the index is built in this file
 * (docs/09 §8.3, §8.5): no production database holds orders yet (ADR-0011,
 * OD-01), every existing row satisfies each constraint (the new column is
 * null everywhere and `customer_user_id` is set everywhere), and the partial
 * index is empty on the new column, so the build is instant.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)

    this.schema.raw(String.raw`ALTER TABLE orders ALTER COLUMN customer_user_id DROP NOT NULL`)
    this.schema.raw(String.raw`ALTER TABLE orders ADD COLUMN contact_phone_hash bytea`)
    this.schema.raw(String.raw`
      ALTER TABLE orders
        ADD CONSTRAINT orders_contact_phone_hash_check
          CHECK (contact_phone_hash IS NULL OR octet_length(contact_phone_hash) = 32),
        ADD CONSTRAINT orders_customer_check
          CHECK (customer_user_id IS NOT NULL OR contact_phone_hash IS NOT NULL
                 OR (shipping_address ->> 'recipient_phone_enc') IS NULL)
    `)
    this.schema.raw(String.raw`
      ALTER TABLE orders
        DROP CONSTRAINT orders_recipient_present_check,
        ADD CONSTRAINT orders_recipient_present_check
          CHECK ((customer_email_snapshot IS NULL AND contact_phone_hash IS NULL)
                 OR ((shipping_address ->> 'recipient_name_enc') IS NOT NULL
                     AND (shipping_address ->> 'recipient_phone_enc') IS NOT NULL))
    `)

    // docs/04 §16.3 INV-08: the previous list plus `contact_phone_hash`.
    this.schema.raw(String.raw`
      CREATE OR REPLACE TRIGGER orders_guard BEFORE UPDATE ON orders FOR EACH ROW
        EXECUTE FUNCTION allow_only_columns('status', 'updated_at', 'idempotency_key_id',
          'shipping_address', 'customer_email_snapshot', 'customer_note', 'contact_phone_hash',
          'verification_status', 'verification_method', 'verified_at', 'verification_notes')
    `)

    // A-60: open COD orders per phone, guest and signed-in orders together.
    this.schema.raw(String.raw`
      CREATE INDEX orders_cod_open_phone_idx ON orders (contact_phone_hash)
        WHERE payment_method = 'cod' AND status IN ('placed', 'in_progress')
          AND contact_phone_hash IS NOT NULL
    `)
  }

  /*
   * Restores the previous state. It works only while no guest order exists:
   * `SET NOT NULL` fails on a row without a customer, which rolls the whole
   * file back.
   */
  async down() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)

    this.schema.raw(String.raw`DROP INDEX orders_cod_open_phone_idx`)
    this.schema.raw(String.raw`
      CREATE OR REPLACE TRIGGER orders_guard BEFORE UPDATE ON orders FOR EACH ROW
        EXECUTE FUNCTION allow_only_columns('status', 'updated_at', 'idempotency_key_id',
          'shipping_address', 'customer_email_snapshot', 'customer_note',
          'verification_status', 'verification_method', 'verified_at', 'verification_notes')
    `)
    this.schema.raw(String.raw`
      ALTER TABLE orders
        DROP CONSTRAINT orders_recipient_present_check,
        ADD CONSTRAINT orders_recipient_present_check
          CHECK (customer_email_snapshot IS NULL
                 OR ((shipping_address ->> 'recipient_name_enc') IS NOT NULL
                     AND (shipping_address ->> 'recipient_phone_enc') IS NOT NULL))
    `)
    this.schema.raw(String.raw`
      ALTER TABLE orders
        DROP CONSTRAINT orders_customer_check,
        DROP CONSTRAINT orders_contact_phone_hash_check
    `)
    this.schema.raw(String.raw`ALTER TABLE orders DROP COLUMN contact_phone_hash`)
    this.schema.raw(String.raw`ALTER TABLE orders ALTER COLUMN customer_user_id SET NOT NULL`)
  }
}
