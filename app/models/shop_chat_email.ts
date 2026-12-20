import { ShopChatEmailSchema } from '#database/schema'
import { belongsTo } from '@adonisjs/lucid/orm'
import type { BelongsTo } from '@adonisjs/lucid/types/relations'
import Shop from './shop.js'

/*
 * docs/04a §14.9 (messaging, proposed; chat part C4). The shop's side of chat's reply emails, one
 * row per shop, keyed by `shop_id`. The model holds the relation only: a check locks the row and
 * moves `emailed_at`, and a press on a stop link sets or clears `stopped_at`, neither through the
 * model.
 */
export default class ShopChatEmail extends ShopChatEmailSchema {
  @belongsTo(() => Shop)
  declare shop: BelongsTo<typeof Shop>
}
