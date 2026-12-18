import { ConversationSchema } from '#database/schema'
import { belongsTo, hasMany } from '@adonisjs/lucid/orm'
import type { BelongsTo, HasMany } from '@adonisjs/lucid/types/relations'
import ChatVisitor from './chat_visitor.js'
import ConversationMessage from './conversation_message.js'
import Shop from './shop.js'
import User from './user.js'

/*
 * docs/04a §14.4 (messaging, proposed; chat parts C2 and C3). A customer's
 * conversation with a shop: a signed-in customer's, or a guest's (no account,
 * and the guest columns instead). The model holds the table's relations only: no
 * code reads or writes a conversation through it. `startConversation` inserts
 * the row with the query builder, both times from the database's `now()`;
 * every later change of `last_*_at` and `*_read_at` is a conditional update in
 * SQL under the row lock (docs/04a §14.4, §14.5); and the reads are query
 * builder reads in app/modules/messaging/queries.ts.
 */
export default class Conversation extends ConversationSchema {
  @belongsTo(() => Shop)
  declare shop: BelongsTo<typeof Shop>

  @belongsTo(() => User, { foreignKey: 'customerUserId' })
  declare customer: BelongsTo<typeof User>

  // docs/04a §14.4: the guest browser that started it; null on an account's, and on a guest's
  // once the visitor is deleted
  @belongsTo(() => ChatVisitor, { foreignKey: 'startedVisitorId' })
  declare startedVisitor: BelongsTo<typeof ChatVisitor>

  // docs/04a §14.5: the messages and item cards, in `created_at` order
  @hasMany(() => ConversationMessage, { foreignKey: 'conversationId' })
  declare messages: HasMany<typeof ConversationMessage>
}
