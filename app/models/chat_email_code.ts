import { ChatEmailCodeSchema } from '#database/schema'
import { belongsTo } from '@adonisjs/lucid/orm'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'
import ChatVisitor from './chat_visitor.js'

/*
 * docs/04a §14.7 (messaging, proposed; chat part C3). The 6-digit code that
 * proves a guest browser owns an email. The model holds the relation only:
 * attempts are counted and codes are consumed by conditional updates in SQL,
 * never by a model save, and `code_hash` is never serialised.
 */
export default class ChatEmailCode extends ChatEmailCodeSchema {
  @belongsTo(() => ChatVisitor, { foreignKey: 'visitorId' })
  declare visitor: BelongsTo<typeof ChatVisitor>
}
