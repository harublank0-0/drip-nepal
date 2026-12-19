import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * Chat part C3 (docs/04a §14.7): the 6-digit code that proves a guest browser
 * owns an email. `code_hash` is an HMAC-SHA-256 of the code (32 bytes), never
 * the code. A code is valid 10 minutes (`expires_at`), takes 5 tries
 * (`attempts`, 0 to 5) and is used once (`consumed_at`), as `user_tokens` are;
 * `chat_email_codes_live_key` keeps one unused code per visitor, so asking for
 * a new one first consumes the old one. A code means nothing without its
 * visitor, so it is deleted with it (`ON DELETE CASCADE`, docs/04 §2.6). Like
 * `user_tokens` it has no `updated_at`. The purge of chat part C6 deletes the
 * expired codes.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      CREATE TABLE chat_email_codes (
        id uuid NOT NULL DEFAULT uuidv7(),
        visitor_id uuid NOT NULL,
        email citext NOT NULL,
        code_hash bytea NOT NULL,
        expires_at timestamptz NOT NULL,
        attempts smallint NOT NULL DEFAULT 0,
        consumed_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT chat_email_codes_pkey PRIMARY KEY (id),
        CONSTRAINT chat_email_codes_visitor_fkey FOREIGN KEY (visitor_id)
          REFERENCES chat_visitors (id) ON DELETE CASCADE,
        CONSTRAINT chat_email_codes_email_check
          CHECK (char_length(email::text) BETWEEN 3 AND 254 AND email::text = lower(btrim(email::text))),
        CONSTRAINT chat_email_codes_code_hash_check CHECK (octet_length(code_hash) = 32),
        CONSTRAINT chat_email_codes_attempts_check CHECK (attempts BETWEEN 0 AND 5)
      );
      CREATE UNIQUE INDEX chat_email_codes_live_key ON chat_email_codes (visitor_id)
        WHERE consumed_at IS NULL
    `)
  }

  async down() {
    this.schema.raw(String.raw`DROP TABLE IF EXISTS chat_email_codes`)
  }
}
