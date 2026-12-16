import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * Chat part C2 (docs/04a §14.5): the messages and item cards of a
 * conversation. `shop_id` is the locked conversation's, never request input,
 * and the composite keys (docs/04 §2.5) refuse a message of another shop's
 * conversation and a card of another shop's product or shop order (23503).
 * `created_at` defaults to `clock_timestamp()`, the time of the insert and
 * not of the transaction's start, so within a conversation its order is
 * commit order (docs/04a §14.5, "Writing a message"). Messages are inserted
 * only, and deleted with their conversation (`ON DELETE CASCADE`, docs/04
 * §2.6, T-ARCH-011).
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      CREATE TABLE conversation_messages (
        id uuid NOT NULL DEFAULT uuidv7(),
        conversation_id uuid NOT NULL,
        shop_id uuid NOT NULL,
        author_side text NOT NULL,
        author_user_id uuid NOT NULL,
        kind text NOT NULL,
        body text,
        product_id uuid,
        shop_order_id uuid,
        client_message_id uuid,
        created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
        CONSTRAINT conversation_messages_pkey PRIMARY KEY (id),
        CONSTRAINT conversation_messages_conversation_fkey FOREIGN KEY (conversation_id, shop_id)
          REFERENCES conversations (id, shop_id) ON DELETE CASCADE,
        CONSTRAINT conversation_messages_author_fkey FOREIGN KEY (author_user_id)
          REFERENCES users (id) ON DELETE RESTRICT,
        CONSTRAINT conversation_messages_product_fkey FOREIGN KEY (product_id, shop_id)
          REFERENCES products (id, shop_id) ON DELETE RESTRICT,
        CONSTRAINT conversation_messages_shop_order_fkey FOREIGN KEY (shop_order_id, shop_id)
          REFERENCES shop_orders (id, shop_id) ON DELETE RESTRICT,
        CONSTRAINT conversation_messages_side_check CHECK (author_side IN ('customer', 'shop')),
        CONSTRAINT conversation_messages_kind_check CHECK (kind IN ('message', 'item')),
        CONSTRAINT conversation_messages_message_check CHECK (kind <> 'message' OR (
          body IS NOT NULL AND char_length(body) BETWEEN 1 AND 2000
          AND product_id IS NULL AND shop_order_id IS NULL AND client_message_id IS NOT NULL)),
        CONSTRAINT conversation_messages_item_check CHECK (kind <> 'item' OR (
          author_side = 'customer' AND body IS NULL AND client_message_id IS NULL
          AND num_nonnulls(product_id, shop_order_id) = 1)),
        CONSTRAINT conversation_messages_client_key UNIQUE (conversation_id, client_message_id)
      );
      CREATE INDEX conversation_messages_conversation_idx
        ON conversation_messages (conversation_id, created_at, id)
    `)
  }

  async down() {
    this.schema.raw(String.raw`DROP TABLE IF EXISTS conversation_messages`)
  }
}
