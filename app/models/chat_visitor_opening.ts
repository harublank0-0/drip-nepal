import { ChatVisitorOpeningSchema } from '#database/schema'
import { belongsTo } from '@adonisjs/lucid/orm'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'
import ChatVisitor from './chat_visitor.js'
import Conversation from './conversation.js'

/*
 * docs/04a §14.8 (messaging, proposed; chat part C4). One conversation that a link in an email has
 * opened in a guest browser. The table has a composite primary key, so no code reads or writes a
 * row through this model (docs/04 §2.15): the press inserts with the query builder, and the read
 * that finds the browser brings the IDs of the conversations opened in it. The model holds the two
 * relations only, as `ChatEmailCode` does.
 */
export default class ChatVisitorOpening extends ChatVisitorOpeningSchema {
  @belongsTo(() => ChatVisitor, { foreignKey: 'visitorId' })
  declare visitor: BelongsTo<typeof ChatVisitor>

  @belongsTo(() => Conversation, { foreignKey: 'conversationId' })
  declare conversation: BelongsTo<typeof Conversation>
}
