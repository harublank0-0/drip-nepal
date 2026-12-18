import { ChatVisitorSchema } from '#database/schema'
import { hasMany } from '@adonisjs/lucid/orm'
import type { HasMany } from '@adonisjs/lucid/types/relations'
import ChatEmailCode from './chat_email_code.js'
import Conversation from './conversation.js'

/*
 * docs/04a §14.6 (messaging, proposed; chat part C3). A guest browser, found by
 * the SHA-256 of its `dn_chat` cookie. The model holds the table's relations
 * only, as `Conversation` does: the messaging module reads and writes visitors
 * with the query builder, in the same transaction as the conversation or code
 * it changes.
 */
export default class ChatVisitor extends ChatVisitorSchema {
  // docs/04a §14.7: the codes asked for in this browser, deleted with it
  @hasMany(() => ChatEmailCode, { foreignKey: 'visitorId' })
  declare emailCodes: HasMany<typeof ChatEmailCode>

  // docs/04a §14.4: the conversations this browser started, while the visitor exists
  @hasMany(() => Conversation, { foreignKey: 'startedVisitorId' })
  declare startedConversations: HasMany<typeof Conversation>
}
