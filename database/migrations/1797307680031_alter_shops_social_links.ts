import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * A shop's social links (docs/04a §6.1; 01 AC-FR-SHOP-003-4): the handle, or for
 * WhatsApp the number, never an address (shared/ui/social_links.ts builds it).
 * All optional, so no default and no rewrite; the checks are added NOT VALID and
 * validated by the next file (docs/09 §8.5).
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      ALTER TABLE shops
        ADD COLUMN instagram_handle text,
        ADD COLUMN tiktok_handle text,
        ADD COLUMN facebook_page text,
        ADD COLUMN whatsapp_e164 text,
        ADD CONSTRAINT shops_instagram_handle_check
          CHECK (instagram_handle ~ '^[A-Za-z0-9._]{1,30}$') NOT VALID,
        ADD CONSTRAINT shops_tiktok_handle_check
          CHECK (tiktok_handle ~ '^[A-Za-z0-9._]{2,24}$') NOT VALID,
        ADD CONSTRAINT shops_facebook_page_check
          CHECK (facebook_page ~ '^([A-Za-z0-9.]{5,50}|profile\.php[\?]id=[0-9]{5,20})$') NOT VALID,
        ADD CONSTRAINT shops_whatsapp_check
          CHECK (whatsapp_e164 ~ '^\+9779[678][0-9]{8}$') NOT VALID
    `)
  }

  async down() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      ALTER TABLE shops
        DROP COLUMN instagram_handle,
        DROP COLUMN tiktok_handle,
        DROP COLUMN facebook_page,
        DROP COLUMN whatsapp_e164
    `)
  }
}
