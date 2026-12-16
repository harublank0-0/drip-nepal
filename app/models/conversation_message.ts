import { ConversationMessageSchema } from '#database/schema'
import { belongsTo } from '@adonisjs/lucid/orm'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'
import Conversation from './conversation.js'
import Product from './product.js'
import ShopOrder from './shop_order.js'

/*
 * docs/04a §14.5 (messaging, proposed; chat part C2). The model holds the
 * table's relations only: no code reads or writes a message through it. A
 * Lucid insert would send `created_at` from the application clock, while the
 * column's default `clock_timestamp()`, taken under the conversation's row
 * lock, keeps `created_at` in commit order (docs/04 §2.15; docs/04a §14.5,
 * "Writing a message"). Messages are written with the query builder
 * (app/modules/messaging/internal/messages.ts) and read with it
 * (app/modules/messaging/queries.ts).
 */
export default class ConversationMessage extends ConversationMessageSchema {
  @belongsTo(() => Conversation, { foreignKey: 'conversationId' })
  declare conversation: BelongsTo<typeof Conversation>

  // A product card's product
  @belongsTo(() => Product, { foreignKey: 'productId' })
  declare product: BelongsTo<typeof Product>

  // An order card's shop order
  @belongsTo(() => ShopOrder, { foreignKey: 'shopOrderId' })
  declare shopOrder: BelongsTo<typeof ShopOrder>
}
