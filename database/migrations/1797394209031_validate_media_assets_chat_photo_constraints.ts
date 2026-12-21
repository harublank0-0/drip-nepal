import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * Validates the five CHECKs that the previous file added NOT VALID to
 * `media_assets` (docs/09 §8.5, docs/04 §20.2.4: a NOT VALID constraint and
 * its VALIDATE are never in the same file). VALIDATE scans without blocking
 * writes.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      ALTER TABLE media_assets
        VALIDATE CONSTRAINT media_assets_uploader_check,
        VALIDATE CONSTRAINT media_assets_chat_private_check,
        VALIDATE CONSTRAINT media_assets_delete_after_check,
        VALIDATE CONSTRAINT media_assets_kind_check,
        VALIDATE CONSTRAINT media_assets_ready_check
    `)
  }

  async down() {
    // A validated constraint cannot be made NOT VALID again; the earlier file's down replaces them.
  }
}
