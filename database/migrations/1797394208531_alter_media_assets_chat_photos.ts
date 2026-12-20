import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * Chat part C5 (docs/04a §7.13): `media_assets` gains the kind `chat_image`,
 * a photo that a customer, a guest or the shop adds to a chat message.
 *
 * - `uploaded_by` may be null, because a guest has no user.
 *   `media_assets_uploader_check` keeps every other kind strict: only a
 *   `chat_image` may have no uploader. The side and the chat of a photo are in
 *   `conversation_photos`, not here: media knows no chat table.
 * - `delete_after` is the one rule for when a chat photo is deleted: 24 hours
 *   from the upload, emptied by Send while a message holds the photo, and set
 *   again to a time already past the clean-up's margin when the photo is
 *   released, by the removal of a sent photo by hand and by the purge of a
 *   conversation's photos (docs/04a §7.13). `media_assets_delete_after_check`
 *   allows it for `chat_image` only, and `media_assets_delete_after_idx` (the
 *   next but one file) serves the daily clean-up.
 * - A photo is private for certain: `media_assets_chat_private_check` refuses
 *   `derived_keys` on a `chat_image`, as `media_assets_kyc_private_check` does
 *   for a KYC document, so nothing of it can ever name a public object. Its two
 *   copies are in the private bucket under keys that follow from its ID.
 * - `media_assets_ready_check` asks `width` and `height` of every ready kind
 *   but `kyc_document`, and `derived_keys` of every one but `kyc_document` and
 *   `chat_image`.
 *
 * Adding a value to a CHECK list (docs/09 §8.5): the two changed constraints
 * are added NOT VALID under a new name and swapped in here, under their old
 * names; the three new ones are added NOT VALID; the next file validates all
 * five alone. No row can fail them: no existing row has the new kind, a null
 * uploader or a `delete_after`. The previous release goes on inserting product
 * images, logos, banners and documents beside the new one.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      ALTER TABLE media_assets
        ALTER COLUMN uploaded_by DROP NOT NULL,
        ADD COLUMN delete_after timestamptz,
        ADD CONSTRAINT media_assets_uploader_check
          CHECK (uploaded_by IS NOT NULL OR kind = 'chat_image') NOT VALID,
        ADD CONSTRAINT media_assets_chat_private_check
          CHECK (kind <> 'chat_image' OR derived_keys IS NULL) NOT VALID,
        ADD CONSTRAINT media_assets_delete_after_check
          CHECK (delete_after IS NULL OR kind = 'chat_image') NOT VALID,
        ADD CONSTRAINT media_assets_kind_check_next
          CHECK (kind IN ('product_image','shop_logo','shop_banner','kyc_document','chat_image'))
          NOT VALID,
        ADD CONSTRAINT media_assets_ready_check_next
          CHECK (status <> 'ready' OR (sha256 IS NOT NULL AND processed_at IS NOT NULL
            AND (kind = 'kyc_document' OR (width IS NOT NULL AND height IS NOT NULL
              AND (kind = 'chat_image' OR derived_keys IS NOT NULL))))) NOT VALID
    `)
    this.schema.raw(String.raw`
      ALTER TABLE media_assets
        DROP CONSTRAINT media_assets_kind_check,
        DROP CONSTRAINT media_assets_ready_check
    `)
    this.schema.raw(String.raw`
      ALTER TABLE media_assets RENAME CONSTRAINT media_assets_kind_check_next
        TO media_assets_kind_check
    `)
    this.schema.raw(String.raw`
      ALTER TABLE media_assets RENAME CONSTRAINT media_assets_ready_check_next
        TO media_assets_ready_check
    `)
  }

  /*
   * Restores the old constraints and the required uploader. It works only
   * while no `chat_image` row exists: the old kind list refuses one, and so
   * does `SET NOT NULL` for a null uploader, which rolls the whole file back.
   * The index of `delete_after` goes with the column.
   */
  async down() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      ALTER TABLE media_assets
        DROP CONSTRAINT media_assets_delete_after_check,
        DROP CONSTRAINT media_assets_chat_private_check,
        DROP CONSTRAINT media_assets_uploader_check,
        DROP CONSTRAINT media_assets_ready_check,
        DROP CONSTRAINT media_assets_kind_check,
        DROP COLUMN delete_after,
        ADD CONSTRAINT media_assets_kind_check
          CHECK (kind IN ('product_image','shop_logo','shop_banner','kyc_document')),
        ADD CONSTRAINT media_assets_ready_check
          CHECK (status <> 'ready' OR (sha256 IS NOT NULL AND processed_at IS NOT NULL
            AND (kind = 'kyc_document' OR (derived_keys IS NOT NULL AND width IS NOT NULL
              AND height IS NOT NULL)))),
        ALTER COLUMN uploaded_by SET NOT NULL
    `)
  }
}
