import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * Chat part C4 (docs/04a §14.8): the single conversations that a link in an
 * email has opened in a guest's browser. One row for each pair of a browser and
 * a conversation. While nothing is written through the link, the row is all the
 * access it gives (docs/07 §4.6 "A link in an email opens one chat"): the read
 * that finds the browser's row brings the IDs of the conversations opened in
 * it, and the ownership rule takes them as bound values. `expires_at` is the
 * link's own expiry, and never later than the life of a link counted from the
 * press.
 *
 * Both foreign keys cascade (docs/04 §2.6): an opening belongs to the browser it
 * was pressed in, so a sign-in or `closeGuestChats` that deletes the browser's
 * row ends it, and it means nothing without its conversation. The primary key
 * is the `ON CONFLICT` target of a press and serves the reads by browser;
 * `chat_visitor_openings_conversation_idx` serves the cascade of a deleted
 * conversation. Like `chat_visitors` it has no `updated_at`.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      CREATE TABLE chat_visitor_openings (
        visitor_id uuid NOT NULL,
        conversation_id uuid NOT NULL,
        expires_at timestamptz NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT chat_visitor_openings_pkey PRIMARY KEY (visitor_id, conversation_id),
        CONSTRAINT chat_visitor_openings_visitor_fkey FOREIGN KEY (visitor_id)
          REFERENCES chat_visitors (id) ON DELETE CASCADE,
        CONSTRAINT chat_visitor_openings_conversation_fkey FOREIGN KEY (conversation_id)
          REFERENCES conversations (id) ON DELETE CASCADE
      );
      CREATE INDEX chat_visitor_openings_conversation_idx
        ON chat_visitor_openings (conversation_id)
    `)
  }

  async down() {
    this.schema.raw(String.raw`DROP TABLE IF EXISTS chat_visitor_openings`)
  }
}
