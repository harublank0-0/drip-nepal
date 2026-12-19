import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * Validates the FK and the three CHECKs that the previous file added NOT VALID
 * to `conversations` (docs/09 §8.5, docs/04 §20.2.4: a NOT VALID constraint and
 * its VALIDATE are never in the same file). VALIDATE scans without blocking
 * writes.
 */
export default class extends BaseSchema {
  async up() {
    this.schema.raw(String.raw`SET LOCAL lock_timeout = '5s'`)
    this.schema.raw(String.raw`
      ALTER TABLE conversations
        VALIDATE CONSTRAINT conversations_started_visitor_fkey,
        VALIDATE CONSTRAINT conversations_guest_name_check,
        VALIDATE CONSTRAINT conversations_guest_email_check,
        VALIDATE CONSTRAINT conversations_customer_check
    `)
  }

  async down() {
    // A validated constraint cannot be made NOT VALID again; the earlier file's down drops it.
  }
}
