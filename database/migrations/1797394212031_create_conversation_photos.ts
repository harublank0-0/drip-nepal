import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * Chat part C5 (docs/04a §14.10): a photo of a chat. The row ties one
 * `chat_image` media asset to one conversation and to the side that uploaded
 * it, from the moment of the upload: the reader of a photo asks whose side it
 * is before it is part of a message. `message_id` and `position` are null
 * until Send puts the photo in a message, and are set together
 * (`conversation_photos_sent_check`); a message holds its photos at positions
 * 1 to 5, each once (`conversation_photos_position_key`, and a null
 * `message_id` is never equal to another).
 *
 * The side is stored and not the guest's browser: the browser's row goes at
 * sign-in and at "Close my chats", and the chat's own ownership rule
 * (`whereCustomer`) says who may open a photo.
 *
 * Composite keys (docs/04 §2.5), as `product_media` has them: the asset key
 * `(media_asset_id, shop_id, media_kind)` refuses another shop's asset and any
 * kind but `chat_image` (a KYC document, a product image), the conversation
 * key `(conversation_id, shop_id)` refuses another shop's conversation, and
 * the message key `(message_id, conversation_id)` refuses a message of another
 * conversation, in the same shop or in another, all with 23503. The message key
 * points to the unique key of the two files before this one. Deleting the media
 * row is refused while a photo holds it (`ON DELETE RESTRICT`); deleting a
 * conversation, or a message, deletes the photo rows (`ON DELETE CASCADE`,
 * docs/04 §2.6, T-ARCH-011) and leaves the media rows. A sent photo's
 * `delete_after` is null, so the clean-up of media never takes it: the photos
 * of a conversation are released (`delete_after` set to a time already past the
 * margin, docs/04a §7.13) before the conversation is deleted, or their copies
 * stay in the private bucket for good. Like `chat_visitor_openings` the table
 * has no `updated_at`.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      CREATE TABLE conversation_photos (
        media_asset_id uuid NOT NULL,
        media_kind text NOT NULL DEFAULT 'chat_image',
        conversation_id uuid NOT NULL,
        shop_id uuid NOT NULL,
        side text NOT NULL,
        message_id uuid,
        position smallint,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT conversation_photos_pkey PRIMARY KEY (media_asset_id),
        CONSTRAINT conversation_photos_asset_fkey
          FOREIGN KEY (media_asset_id, shop_id, media_kind)
          REFERENCES media_assets (id, shop_id, kind) ON DELETE RESTRICT,
        CONSTRAINT conversation_photos_conversation_fkey FOREIGN KEY (conversation_id, shop_id)
          REFERENCES conversations (id, shop_id) ON DELETE CASCADE,
        CONSTRAINT conversation_photos_message_fkey FOREIGN KEY (message_id, conversation_id)
          REFERENCES conversation_messages (id, conversation_id) ON DELETE CASCADE,
        CONSTRAINT conversation_photos_media_kind_check CHECK (media_kind = 'chat_image'),
        CONSTRAINT conversation_photos_side_check CHECK (side IN ('customer', 'shop')),
        CONSTRAINT conversation_photos_sent_check CHECK (
          (message_id IS NULL) = (position IS NULL)
          AND (position IS NULL OR position BETWEEN 1 AND 5)),
        CONSTRAINT conversation_photos_position_key UNIQUE (message_id, position)
      );
      CREATE INDEX conversation_photos_conversation_idx ON conversation_photos (conversation_id)
    `)
  }

  /*
   * Refuses while the table has rows: dropping it would lose which chat and
   * which message each photo belongs to. Each file goes down in its own
   * transaction, so when a later file then refused (a chat image or a message
   * without text), the table would already be gone and its sent photos would
   * belong to no chat after the next `up`. The error stops the batch here.
   */
  async down() {
    this.schema.raw(String.raw`
      DO $$ BEGIN
        IF EXISTS (SELECT 1 FROM conversation_photos) THEN
          RAISE EXCEPTION 'conversation_photos holds rows: down would lose their chats and messages';
        END IF;
      END $$
    `)
    this.schema.raw(String.raw`DROP TABLE IF EXISTS conversation_photos`)
  }
}
