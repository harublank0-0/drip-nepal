import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * Chat part C4 (docs/04a §14.4): the customer's side of the reply emails, four
 * columns of `conversations`. `customer_emailed_at` is the database's time of
 * the last claimed email (when the next may go, and which messages it
 * announced); `customer_emails_stopped_at` is "Stop emails about this chat";
 * `customer_unproved_emails` counts the emails claimed while nobody had proved
 * the address; `guest_email_proved_at` is when the reader of a guest's address
 * showed they read it (docs/07 §4.6 "What proves a guest's address").
 *
 * Every column is nullable or has a constant default, so the previous release
 * goes on inserting conversations and moving them into accounts beside the new
 * one (docs/09 §8.5). `guest_email_proved_at` is no term of
 * `conversations_customer_check`: the move into an account leaves it as it is,
 * and nothing reads it on an account's conversation.
 *
 * The CHECK is added NOT VALID, and the next file validates it (docs/09 §8.5).
 * It cannot fail on an existing row: the column is new, so every row holds 0.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      ALTER TABLE conversations
        ADD COLUMN customer_emailed_at timestamptz,
        ADD COLUMN customer_emails_stopped_at timestamptz,
        ADD COLUMN customer_unproved_emails smallint NOT NULL DEFAULT 0,
        ADD COLUMN guest_email_proved_at timestamptz,
        ADD CONSTRAINT conversations_unproved_emails_check
          CHECK (customer_unproved_emails >= 0) NOT VALID
    `)
  }

  async down() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      ALTER TABLE conversations
        DROP CONSTRAINT conversations_unproved_emails_check,
        DROP COLUMN guest_email_proved_at,
        DROP COLUMN customer_unproved_emails,
        DROP COLUMN customer_emails_stopped_at,
        DROP COLUMN customer_emailed_at
    `)
  }
}
