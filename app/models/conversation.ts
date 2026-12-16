import { ConversationSchema } from '#database/schema'
import { belongsTo, hasMany } from '@adonisjs/lucid/orm'
import type { BelongsTo, HasMany } from '@adonisjs/lucid/types/relations'
import ConversationMessage from './conversation_message.js'
import Shop from './shop.js'
import User from './user.js'

/*
 * docs/04a §14.4 (messaging, proposed; chat part C2). A signed-in customer's
 * conversation with a shop. Actions move `last_*_at` and `*_read_at` with
 * conditional query-builder updates under the row lock (docs/04a §14.4), so
 * this model is for reads and for the insert of a new conversation.
 */
export default class Conversation extends ConversationSchema {
  @belongsTo(() => Shop)
  declare shop: BelongsTo<typeof Shop>

  @belongsTo(() => User, { foreignKey: 'customerUserId' })
  declare customer: BelongsTo<typeof User>

  // docs/04a §14.5: the messages and item cards, in `created_at` order
  @hasMany(() => ConversationMessage, { foreignKey: 'conversationId' })
  declare messages: HasMany<typeof ConversationMessage>
}
