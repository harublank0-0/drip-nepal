import type { HttpContext } from '@adonisjs/core/http'
import { adjustInventory } from '#modules/inventory/actions/adjust_inventory'
import { stocktakeInventory } from '#modules/inventory/actions/stocktake_inventory'
import { setLowStockThreshold } from '#modules/shops/actions/set_low_stock_threshold'
import { assertShopGate, assertShopPermission } from '#modules/shops/permissions'
import { inventoryChangeJson } from '#transformers/seller/inventory_transformer'
import { closedQuery } from '#controllers/support/cursor'
import { idempotencyScope, sellerActor, sendIdempotent } from '#controllers/support/http'
import { shopStockListQuery, shopStockTable } from '#controllers/support/shop_stock_list'
import { assertKnownMembers } from '#validators/support/strict_keys'
import {
  ADJUST_INVENTORY_MEMBERS,
  adjustInventoryValidator,
} from '#validators/inventory/adjust_inventory'
import {
  LOW_STOCK_THRESHOLD_MEMBERS,
  setLowStockThresholdValidator,
} from '#validators/inventory/set_low_stock_threshold'
import {
  STOCKTAKE_INVENTORY_MEMBERS,
  stocktakeInventoryValidator,
} from '#validators/inventory/stocktake_inventory'

/*
 * The seller's stock (docs/06 §13.5, §14.3; 05 §5.9; 02 J-11; R1-S part
 * 2c). Routes in start/routes/api_v1/seller.ts, named by their
 * operationIds, behind `auth` and `seller_context`, which answers another
 * shop's slug with the 404 of an unknown one; a variant of another shop is
 * the same 404 (T-SEC-001). Each checks its permission, then the status gate
 * of docs/07 §4.4: the list opens while the shop is `active` or `suspended`
 * (`products_view`), the writes while it is `active` (`products_edit`, the
 * "products edit, publish; inventory" column).
 *
 * - `listInventory` (`shop.products.view`): a cursor list by product, there
 *   and back, with its total and the numbers of its tabs (06 §6.2, §6.3);
 *   its parameters are in app/controllers/support/shop_stock_list.ts.
 * - `adjustInventory` ⚷ and `stocktakeInventory` ⚷
 *   (`shop.inventory.adjust`): 201 with the stock row and the movement; a
 *   replay returns the stored answer with `Idempotency-Replayed`.
 * - `setLowStockThreshold` (proposed; `shop.inventory.adjust`): 200 with the number in force. The
 *   whole of it is in the request, so sent twice it is written once.
 *
 * Unknown body members are 422 `unknown_field` before the validator
 * (T-SEC-003); no write takes a query parameter (the validator reads the
 * query and body merged).
 */
export default class InventoryItemsController {
  // listInventory
  async index(ctx: HttpContext) {
    assertShopPermission(ctx.shop, 'shop.products.view')
    assertShopGate(ctx.shop, 'products_view')
    const { items, meta } = await shopStockTable(ctx.shop.id, shopStockListQuery(ctx))
    return { data: items, meta }
  }

  // setLowStockThreshold
  async replaceThreshold(ctx: HttpContext) {
    closedQuery(ctx, [])
    assertShopPermission(ctx.shop, 'shop.inventory.adjust')
    assertShopGate(ctx.shop, 'products_edit')
    assertKnownMembers(ctx.request.body(), LOW_STOCK_THRESHOLD_MEMBERS)
    const { units } = await ctx.request.validateUsing(setLowStockThresholdValidator)
    return {
      data: await setLowStockThreshold({ shop: ctx.shop, units }, { actor: sellerActor(ctx) }),
    }
  }

  // adjustInventory ⚷
  async adjust(ctx: HttpContext) {
    closedQuery(ctx, [])
    assertShopPermission(ctx.shop, 'shop.inventory.adjust')
    assertShopGate(ctx.shop, 'products_edit')
    assertKnownMembers(ctx.request.body(), ADJUST_INVENTORY_MEMBERS)
    const input = await ctx.request.validateUsing(adjustInventoryValidator)
    const result = await adjustInventory(
      {
        shopId: ctx.shop.id,
        variantId: ctx.params.variantId,
        delta: input.delta,
        reasonCode: input.reason_code,
        note: input.note ?? null,
      },
      {
        actor: sellerActor(ctx),
        // An omitted, null or blank note is one request (06 §7.2), so a retry replays either way.
        idempotency: idempotencyScope(ctx, 'adjustInventory', {
          ...input,
          note: input.note ?? null,
        }),
        present: (change) => ({ data: inventoryChangeJson(change) }),
      }
    )
    return sendIdempotent(ctx, result)
  }

  // stocktakeInventory ⚷
  async stocktake(ctx: HttpContext) {
    closedQuery(ctx, [])
    assertShopPermission(ctx.shop, 'shop.inventory.adjust')
    assertShopGate(ctx.shop, 'products_edit')
    assertKnownMembers(ctx.request.body(), STOCKTAKE_INVENTORY_MEMBERS)
    const input = await ctx.request.validateUsing(stocktakeInventoryValidator)
    const result = await stocktakeInventory(
      {
        shopId: ctx.shop.id,
        variantId: ctx.params.variantId,
        countedQuantity: input.counted_quantity,
        expectedOnHand: input.expected_on_hand,
      },
      {
        actor: sellerActor(ctx),
        idempotency: idempotencyScope(ctx, 'stocktakeInventory', input),
        present: (change) => ({ data: inventoryChangeJson(change) }),
      }
    )
    return sendIdempotent(ctx, result)
  }
}
