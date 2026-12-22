import { BaseSchema } from '@adonisjs/lucid/schema'

/*
 * Chat part C6 (docs/04a §14.4): the index that the nightly deletion of old
 * chats reads, oldest `last_message_at` first, without the held ones. Every
 * message moves `last_message_at`, so each message writes this index too.
 *
 * Built in a file of its own with the transaction off, as the rule is for every
 * index of an existing table (docs/09 §8.3): the first statement drops what an
 * interrupted build may have left `INVALID`.
 */
export default class extends BaseSchema {
  static disableTransactions = true

  async up() {
    this.schema.raw(String.raw`DROP INDEX CONCURRENTLY IF EXISTS conversations_purge_idx`)
    this.schema.raw(String.raw`
      CREATE INDEX CONCURRENTLY conversations_purge_idx
        ON conversations (last_message_at) WHERE held_at IS NULL
    `)
  }

  async down() {
    this.schema.raw(String.raw`DROP INDEX CONCURRENTLY IF EXISTS conversations_purge_idx`)
  }
}
