import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * Chat part C3 (docs/04a §14.6): a guest browser. A visitor is found by the
 * SHA-256 of its `dn_chat` cookie (`token_hash`, 32 bytes; the cookie itself is
 * never stored), as a guest cart is found by `carts.guest_token_hash`. It holds
 * the email the browser has proved with a code, `verified_email` and
 * `verified_at` together or both null. Like `user_tokens` it has no
 * `updated_at`: `last_seen_at` is the time of the browser's last chat write,
 * moved forward at most once a day. The purge of chat part C6 deletes the
 * visitors nobody uses (docs/04a §14.6).
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      CREATE TABLE chat_visitors (
        id uuid NOT NULL DEFAULT uuidv7(),
        token_hash bytea NOT NULL,
        verified_email citext,
        verified_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        last_seen_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT chat_visitors_pkey PRIMARY KEY (id),
        CONSTRAINT chat_visitors_token_hash_key UNIQUE (token_hash),
        CONSTRAINT chat_visitors_token_hash_check CHECK (octet_length(token_hash) = 32),
        CONSTRAINT chat_visitors_verified_email_check
          CHECK (char_length(verified_email::text) BETWEEN 3 AND 254
                 AND verified_email::text = lower(btrim(verified_email::text))),
        CONSTRAINT chat_visitors_verified_check CHECK ((verified_email IS NULL) = (verified_at IS NULL))
      )
    `)
  }

  async down() {
    this.schema.raw(String.raw`DROP TABLE IF EXISTS chat_visitors`)
  }
}
