import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * Chat part C4 (docs/04a §14.9): the shop's side of the reply emails, one row
 * per shop. A shop gets one email for all its chats, so its state belongs to no
 * conversation, and it is not two columns of `shops` because no chat action may
 * lock a `shops` row (docs/04a §14.4 "Locks"): every check of a shop's chats
 * locks this row instead, after its conversation's. `emailed_at` is when the
 * last email about waiting chats was claimed, `stopped_at` when the shop's chat
 * emails were stopped; both are null until then. The row is made by the first
 * check for a shop or the first press on a stop link, and nothing deletes it
 * (`ON DELETE RESTRICT`, as every foreign key to `shops`).
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      CREATE TABLE shop_chat_emails (
        shop_id uuid NOT NULL,
        emailed_at timestamptz,
        stopped_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT shop_chat_emails_pkey PRIMARY KEY (shop_id),
        CONSTRAINT shop_chat_emails_shop_fkey FOREIGN KEY (shop_id)
          REFERENCES shops (id) ON DELETE RESTRICT
      );
      CREATE TRIGGER shop_chat_emails_set_updated_at BEFORE UPDATE ON shop_chat_emails
        FOR EACH ROW EXECUTE FUNCTION set_updated_at()
    `)
  }

  async down() {
    this.schema.raw(String.raw`DROP TABLE IF EXISTS shop_chat_emails`)
  }
}
