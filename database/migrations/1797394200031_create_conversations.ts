import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * Chat part C2 (docs/04a §14.4): a customer's conversation with a shop. Only
 * a signed-in customer's conversation exists yet; chat part C3 makes
 * `customer_user_id` nullable and adds the guest columns. `(id, shop_id)` is
 * the target of the composite key of `conversation_messages` (docs/04 §2.5).
 * `conversations_last_message_check` keeps `last_message_at` the later of the
 * two sides' times (`GREATEST` ignores a null, so it equals
 * `last_customer_message_at` until the shop answers).
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      CREATE TABLE conversations (
        id uuid NOT NULL DEFAULT uuidv7(),
        shop_id uuid NOT NULL,
        customer_user_id uuid NOT NULL,
        started_from text NOT NULL,
        last_message_at timestamptz NOT NULL,
        last_customer_message_at timestamptz NOT NULL,
        last_shop_message_at timestamptz,
        customer_read_at timestamptz,
        shop_read_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT conversations_pkey PRIMARY KEY (id),
        CONSTRAINT conversations_id_shop_id_key UNIQUE (id, shop_id),
        CONSTRAINT conversations_shop_fkey FOREIGN KEY (shop_id) REFERENCES shops (id) ON DELETE RESTRICT,
        CONSTRAINT conversations_customer_fkey FOREIGN KEY (customer_user_id)
          REFERENCES users (id) ON DELETE RESTRICT,
        CONSTRAINT conversations_started_from_check CHECK (started_from IN ('product', 'order', 'cart', 'checkout')),
        CONSTRAINT conversations_last_message_check
          CHECK (last_message_at = GREATEST(last_customer_message_at, last_shop_message_at))
      );
      CREATE INDEX conversations_shop_idx ON conversations (shop_id, last_message_at DESC, id DESC);
      CREATE INDEX conversations_customer_idx ON conversations (customer_user_id, last_message_at DESC, id DESC);
      CREATE TRIGGER conversations_set_updated_at BEFORE UPDATE ON conversations
        FOR EACH ROW EXECUTE FUNCTION set_updated_at()
    `)
  }

  async down() {
    this.schema.raw(String.raw`DROP TABLE IF EXISTS conversations`)
  }
}
