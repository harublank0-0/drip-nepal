import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * Chat part C3 (docs/04a §14.4): a guest's conversation. `customer_user_id`
 * becomes nullable, and the guest side is five columns: the name and email the
 * guest typed, the browser that started it (`started_visitor_id`, null once its
 * visitor is deleted) and the consent (`guest_age_confirmed_at`, the server's
 * time; `guest_notice_version`, the privacy notice the guest saw).
 * `conversations_customer_check` makes the two sides exclusive: the account and
 * no guest column, or the four guest columns and no account, where
 * `started_visitor_id` may be null. Every row so far is the first kind.
 *
 * The FK and the CHECKs are added NOT VALID, and the next file validates them
 * (docs/09 §8.5). The two indexes are built in this file, as
 * `orders_cod_open_phone_idx` was (1795934416024): both are partial, and no
 * existing row meets either predicate (`started_visitor_id IS NOT NULL`: the
 * column is new, so it is null in every row; `customer_user_id IS NULL`: every
 * row has an account), so they build empty. No production database holds a
 * conversation yet either (chat is off, ADR-0011, OD-01), so a `CONCURRENTLY`
 * file for each would guard nothing.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      ALTER TABLE conversations
        ALTER COLUMN customer_user_id DROP NOT NULL,
        ADD COLUMN guest_name text,
        ADD COLUMN guest_email citext,
        ADD COLUMN started_visitor_id uuid,
        ADD COLUMN guest_age_confirmed_at timestamptz,
        ADD COLUMN guest_notice_version text,
        ADD CONSTRAINT conversations_started_visitor_fkey FOREIGN KEY (started_visitor_id)
          REFERENCES chat_visitors (id) ON DELETE SET NULL NOT VALID,
        ADD CONSTRAINT conversations_guest_name_check
          CHECK (char_length(guest_name) BETWEEN 1 AND 80) NOT VALID,
        ADD CONSTRAINT conversations_guest_email_check
          CHECK (char_length(guest_email::text) BETWEEN 3 AND 254
                 AND guest_email::text = lower(btrim(guest_email::text))) NOT VALID,
        ADD CONSTRAINT conversations_customer_check CHECK (
          (customer_user_id IS NOT NULL AND num_nonnulls(guest_name, guest_email,
            started_visitor_id, guest_age_confirmed_at, guest_notice_version) = 0)
          OR (customer_user_id IS NULL AND num_nulls(guest_name, guest_email,
            guest_age_confirmed_at, guest_notice_version) = 0)
        ) NOT VALID
    `)
    this.schema.raw(String.raw`
      CREATE INDEX conversations_visitor_idx
        ON conversations (started_visitor_id, last_message_at DESC, id DESC)
        WHERE started_visitor_id IS NOT NULL;
      CREATE INDEX conversations_guest_email_idx
        ON conversations (guest_email, last_message_at DESC, id DESC)
        WHERE customer_user_id IS NULL
    `)
  }

  /*
   * Restores the signed-in-only table. It works only while no guest
   * conversation exists: `SET NOT NULL` fails on a row without an account,
   * which rolls the whole file back.
   */
  async down() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      DROP INDEX conversations_guest_email_idx;
      DROP INDEX conversations_visitor_idx
    `)
    this.schema.raw(String.raw`
      ALTER TABLE conversations
        DROP CONSTRAINT conversations_customer_check,
        DROP CONSTRAINT conversations_guest_email_check,
        DROP CONSTRAINT conversations_guest_name_check,
        DROP CONSTRAINT conversations_started_visitor_fkey,
        DROP COLUMN guest_notice_version,
        DROP COLUMN guest_age_confirmed_at,
        DROP COLUMN started_visitor_id,
        DROP COLUMN guest_email,
        DROP COLUMN guest_name,
        ALTER COLUMN customer_user_id SET NOT NULL
    `)
  }
}
