import type { HttpContext } from '@adonisjs/core/http'
import { DomainError } from '#exceptions/domain_error'
import { acceptShopOrder } from '#modules/orders/actions/accept_shop_order'
import { addShopOrderComment } from '#modules/orders/actions/add_shop_order_comment'
import { recordCodCollection } from '#modules/orders/actions/record_cod_collection'
import { recordFulfillmentEvent } from '#modules/orders/actions/record_fulfillment_event'
import { recordPhoneConfirmation } from '#modules/orders/actions/record_phone_confirmation'
import { rejectShopOrder } from '#modules/orders/actions/reject_shop_order'
import { sellerShopOrderView } from '#modules/orders/queries'
import { assertShopGate, assertShopPermission, shopMay } from '#modules/shops/permissions'
import {
  codCollectionResultJson,
  fulfillmentResultJson,
} from '#transformers/seller/fulfillment_result_transformer'
import { addedCommentJson } from '#transformers/seller/shop_order_comment_transformer'
import { shopOrderOutcomeJson } from '#transformers/seller/shop_order_outcome_transformer'
import { shopOrderSellerJson } from '#transformers/seller/shop_order_seller_transformer'
import { closedQuery } from '#controllers/support/cursor'
import { idempotencyScope, sellerActor, sendIdempotent } from '#controllers/support/http'
import {
  shopOrderCommentList,
  shopOrderCommentsQuery,
} from '#controllers/support/shop_order_comments'
import { shopOrderListQuery, shopOrderTable } from '#controllers/support/shop_order_list'
import { shopParcelListQuery, shopParcelTable } from '#controllers/support/shop_parcel_list'
import { assertKnownItemMembers, assertKnownMembers } from '#validators/support/strict_keys'
import {
  ADD_COMMENT_MEMBERS,
  addShopOrderCommentValidator,
  assertCodCollectionFields,
  assertFulfillmentEventFields,
  COD_COLLECTION_MEMBERS,
  FULFILLMENT_EVENT_MEMBERS,
  FULFILLMENT_ITEM_MEMBERS,
  recordCodCollectionValidator,
  recordFulfillmentEventValidator,
  REJECT_ITEM_MEMBERS,
  REJECT_SHOP_ORDER_MEMBERS,
  rejectShopOrderValidator,
} from '#validators/seller/orders'

/*
 * The shop's orders (docs/06 §13.5 `listShopOrders`, `getShopOrder`, `acceptShopOrder`,
 * `rejectShopOrder`, `recordPhoneConfirmation`; 02 J-12 steps 1 to 5, AC-J12-01,
 * AC-J12-02; 01 FR-ORD-003, FR-ORD-008, FR-ORD-009; 07 §5.2; R1-S parts 6a, 6b-i and
 * 6b-ii). Routes in start/routes/api_v1/seller.ts, named by their operationIds,
 * behind `auth` and `seller_context`, which answers another shop's slug, or a
 * caller who is not the shop's owner or an active member, with the 404 of an
 * unknown one (T-SEC-001). Each checks `shop.orders.view` (403 `FORBIDDEN` for a
 * `catalog_editor`), then the "orders view" status gate of 07 §4.4 (`orders_view`:
 * open while `active` or `suspended`), and only then its query parameters, so a
 * member without the permission gets 403 whatever the query string holds. A masked
 * name that does not decrypt is logged on the request's logger (the transformer's
 * `MaskOptions`). Fulfilment events since R1-S part 6d-i. The seller's order pages read the
 * same queries and transformer
 * (app/controllers/seller/orders/orders_controller.ts), so a prop and an answer
 * cannot drift. Like every API answer, each is `private, no-store` (the security
 * headers middleware, docs/03 §12.5).
 *
 * - `listShopOrders`: a cursor list (06 §6.2) of the shop orders that reached
 *   `awaiting_acceptance` (07 §5.2 rule 0), with the closed parameter list of 06
 *   §6.3 (`shopOrderListQuery`): `status`, `from`, `to`, `late`, `q`, `sort`. `meta`
 *   also has the page before, the total and the number of each status, for the seller's
 *   table (`shopOrderTable`). Each row carries `recipient_masked`, never `recipient`, for every role (07 §5.2 rule 1).
 * - `listShopParcels` (proposed; vendor workspace part V4a): the shop's live parcels by the step
 *   each is at, under the same permission and gate, with the closed parameter list of 06 §6.3
 *   (`shopParcelListQuery`): `step`, `q`, `sort`. Each row is masked like the orders list's.
 * - `getShopOrder`: one shop order by its number (any case, the router upper-cases
 *   it, 06 §3.1); another shop's number, an unknown one and one that never reached
 *   `awaiting_acceptance` answer the same 404 (T-SEC-001, AC-FR-ORD-008-1).
 *   `recipient` and `customer_note` are sent for a member with
 *   `shop.customer_contact.view` inside the window of 07 §5.2 rule 2, else null; no
 *   query parameter.
 * - `acceptShopOrder` ⚷ and `rejectShopOrder` ⚷ (R1-S part 6b-i), under
 *   `shop.orders.process` and the `orders_process` gate (open while `active`, and while
 *   `suspended` in `fulfill_existing` mode, 07 §4.4): no query parameter, and only the
 *   body members of the operation (`unknown_field` otherwise, T-SEC-003). Accepting
 *   takes no body. Rejecting takes `scope`, `reason` and `note`; only `scope: "all"`
 *   is built, so `scope: "items"` is 422 `not_available` and `items` with `all` is 422
 *   `not_allowed` (01 §5.5). Both answer `ShopOrderOutcome`, never a recipient, since
 *   the answer is stored with the key.
 * - `recordPhoneConfirmation` ⚷ (proposed; R1-S part 6b-ii): the shop records that
 *   the customer of a guest order confirmed it on the phone, under the same permission,
 *   gate and rules as accepting; no body. It answers `ShopOrderOutcome`.
 * - `recordFulfillmentEvent` ⚷ (R1-S part 6d-i): one step of the parcel's journey on the
 *   manual path (05 §6.3), under the same permission, gate and rules as accepting. The
 *   body is `FulfillmentEventRequest`; which members go with which event is
 *   `assertFulfillmentEventFields`. It answers `FulfillmentResult`, with no recipient.
 *   `returned_to_origin` with its restock lines since R1-S part 6d-ii.
 * - `recordCodCollection` ⚷ (R1-S part 6d-ii): the COD outcome (05 §6.5), under the same
 *   permission, gate and rules. The body is `CodCollectionRequest` (`outcome`,
 *   `amount_minor` with `collected` only, `note`); it answers `CodCollectionResult`.
 * - `listShopOrderComments` (proposed; vendor workspace part V4b): the comments on one shop order,
 *   newest first, under the permission, the gate and the 404 of `getShopOrder`; the words follow
 *   the recipient's rule (`shop_order_comment_transformer.ts`).
 * - `addShopOrderComment` ⚷ (proposed): a note for the shop's team, the default, or a comment the
 *   courier reads too, under the same permission, gate and rules as accepting. The body is
 *   `AddShopOrderCommentRequest` (`audience`, `body`); the answer never holds the words.
 */
export default class ShopOrdersController {
  // listShopOrders
  async listShopOrders(ctx: HttpContext) {
    assertShopPermission(ctx.shop, 'shop.orders.view')
    assertShopGate(ctx.shop, 'orders_view')
    const query = shopOrderListQuery(ctx)
    const { items, meta } = await shopOrderTable(ctx.shop.id, query, {
      now: new Date(),
      logger: ctx.logger,
    })
    return { data: items, meta }
  }

  // listShopParcels
  async listShopParcels(ctx: HttpContext) {
    assertShopPermission(ctx.shop, 'shop.orders.view')
    assertShopGate(ctx.shop, 'orders_view')
    const query = shopParcelListQuery(ctx)
    const { items, meta } = await shopParcelTable(ctx.shop.id, query, { logger: ctx.logger })
    return { data: items, meta }
  }

  // getShopOrder
  async getShopOrder(ctx: HttpContext) {
    assertShopPermission(ctx.shop, 'shop.orders.view')
    assertShopGate(ctx.shop, 'orders_view')
    closedQuery(ctx, [])
    const number = String(ctx.params.shopOrderNumber)
    const shopOrder = await sellerShopOrderView(ctx.shop.id, number)
    if (!shopOrder) throw new DomainError('NOT_FOUND')
    return {
      data: shopOrderSellerJson(
        shopOrder,
        { mayViewContact: shopMay(ctx.shop.actor, 'shop.customer_contact.view') },
        new Date(),
        { logger: ctx.logger }
      ),
    }
  }

  // acceptShopOrder ⚷
  async acceptShopOrder(ctx: HttpContext) {
    closedQuery(ctx, [])
    assertShopPermission(ctx.shop, 'shop.orders.process')
    assertShopGate(ctx.shop, 'orders_process')
    assertKnownMembers(ctx.request.body(), [])
    const result = await acceptShopOrder(
      { shopId: ctx.shop.id, shopOrderNumber: String(ctx.params.shopOrderNumber) },
      {
        actor: sellerActor(ctx),
        idempotency: idempotencyScope(ctx, 'acceptShopOrder', {}),
        present: (outcome) => ({ data: shopOrderOutcomeJson(outcome) }),
      }
    )
    return sendIdempotent(ctx, result)
  }

  // rejectShopOrder ⚷
  async rejectShopOrder(ctx: HttpContext) {
    closedQuery(ctx, [])
    assertShopPermission(ctx.shop, 'shop.orders.process')
    assertShopGate(ctx.shop, 'orders_process')
    assertKnownMembers(ctx.request.body(), REJECT_SHOP_ORDER_MEMBERS)
    assertKnownItemMembers(ctx.request.body(), 'items', REJECT_ITEM_MEMBERS)
    const input = await ctx.request.validateUsing(rejectShopOrderValidator)
    if (input.scope === 'items' && !input.items?.length) {
      throw new DomainError('VALIDATION_FAILED', {
        detail: 'Some fields need attention.',
        errors: [
          {
            field: 'items',
            code: 'required',
            message: 'Say which items to reject, and how many units of each.',
          },
        ],
      })
    }
    if (input.scope === 'all' && input.items !== undefined) {
      throw new DomainError('VALIDATION_FAILED', {
        detail: 'Some fields need attention.',
        errors: [
          {
            field: 'items',
            code: 'not_allowed',
            message: 'Items are for rejecting some items; this rejects the whole order.',
          },
        ],
      })
    }
    const items =
      input.items?.map((item) => ({
        orderItemId: item.order_item_id,
        quantity: item.quantity,
      })) ?? null
    const result = await rejectShopOrder(
      {
        shopId: ctx.shop.id,
        shopOrderNumber: String(ctx.params.shopOrderNumber),
        items,
        reason: input.reason,
        note: input.note ?? null,
      },
      {
        actor: sellerActor(ctx),
        // An omitted, null or blank note is one request (06 §7.2), so a retry replays either way.
        idempotency: idempotencyScope(ctx, 'rejectShopOrder', {
          scope: input.scope,
          ...(input.items ? { items: input.items } : {}),
          reason: input.reason,
          note: input.note ?? null,
        }),
        present: (outcome) => ({ data: shopOrderOutcomeJson(outcome) }),
      }
    )
    return sendIdempotent(ctx, result)
  }

  // recordPhoneConfirmation ⚷ (proposed)
  async recordPhoneConfirmation(ctx: HttpContext) {
    closedQuery(ctx, [])
    assertShopPermission(ctx.shop, 'shop.orders.process')
    assertShopGate(ctx.shop, 'orders_process')
    assertKnownMembers(ctx.request.body(), [])
    const result = await recordPhoneConfirmation(
      { shopId: ctx.shop.id, shopOrderNumber: String(ctx.params.shopOrderNumber) },
      {
        actor: sellerActor(ctx),
        idempotency: idempotencyScope(ctx, 'recordPhoneConfirmation', {}),
        present: (outcome) => ({ data: shopOrderOutcomeJson(outcome) }),
      }
    )
    return sendIdempotent(ctx, result)
  }

  // recordFulfillmentEvent ⚷
  async recordFulfillmentEvent(ctx: HttpContext) {
    closedQuery(ctx, [])
    assertShopPermission(ctx.shop, 'shop.orders.process')
    assertShopGate(ctx.shop, 'orders_process')
    assertKnownMembers(ctx.request.body(), FULFILLMENT_EVENT_MEMBERS)
    assertKnownItemMembers(ctx.request.body(), 'items', FULFILLMENT_ITEM_MEMBERS)
    const input = await ctx.request.validateUsing(recordFulfillmentEventValidator)
    assertFulfillmentEventFields(input)
    const values = {
      event: input.event,
      courier_name: input.courier_name ?? null,
      tracking_number: input.tracking_number ?? null,
      tracking_url: input.tracking_url ?? null,
      failure_reason: input.failure_reason ?? null,
      note: input.note ?? null,
      items: input.items ?? null,
    }
    const result = await recordFulfillmentEvent(
      {
        shopId: ctx.shop.id,
        shopOrderNumber: String(ctx.params.shopOrderNumber),
        event: values.event,
        courierName: values.courier_name,
        trackingNumber: values.tracking_number,
        trackingUrl: values.tracking_url,
        failureReason: values.failure_reason,
        note: values.note,
        items:
          values.items?.map((item) => ({
            orderItemId: item.order_item_id,
            restockQuantity: item.restock_quantity,
          })) ?? null,
      },
      {
        actor: sellerActor(ctx),
        // An omitted, null or blank optional member is one request (06 §7.2).
        idempotency: idempotencyScope(ctx, 'recordFulfillmentEvent', values),
        present: (outcome) => ({ data: fulfillmentResultJson(outcome) }),
      }
    )
    return sendIdempotent(ctx, result)
  }

  // recordCodCollection ⚷
  async recordCodCollection(ctx: HttpContext) {
    closedQuery(ctx, [])
    assertShopPermission(ctx.shop, 'shop.orders.process')
    assertShopGate(ctx.shop, 'orders_process')
    assertKnownMembers(ctx.request.body(), COD_COLLECTION_MEMBERS)
    const input = await ctx.request.validateUsing(recordCodCollectionValidator)
    assertCodCollectionFields(input)
    const values = {
      outcome: input.outcome,
      amount_minor: input.amount_minor ?? null,
      note: input.note ?? null,
    }
    const result = await recordCodCollection(
      {
        shopId: ctx.shop.id,
        shopOrderNumber: String(ctx.params.shopOrderNumber),
        outcome: values.outcome,
        amountMinor: values.amount_minor,
        note: values.note,
      },
      {
        actor: sellerActor(ctx),
        idempotency: idempotencyScope(ctx, 'recordCodCollection', values),
        present: (outcome) => ({ data: codCollectionResultJson(outcome) }),
      }
    )
    return sendIdempotent(ctx, result)
  }

  // listShopOrderComments (proposed)
  async listShopOrderComments(ctx: HttpContext) {
    assertShopPermission(ctx.shop, 'shop.orders.view')
    assertShopGate(ctx.shop, 'orders_view')
    const number = String(ctx.params.shopOrderNumber)
    const list = await shopOrderCommentList(ctx, number, shopOrderCommentsQuery(ctx, number))
    if (!list) throw new DomainError('NOT_FOUND')
    return list
  }

  // addShopOrderComment ⚷ (proposed)
  async addShopOrderComment(ctx: HttpContext) {
    closedQuery(ctx, [])
    assertShopPermission(ctx.shop, 'shop.orders.process')
    assertShopGate(ctx.shop, 'orders_process')
    assertKnownMembers(ctx.request.body(), ADD_COMMENT_MEMBERS)
    const input = await ctx.request.validateUsing(addShopOrderCommentValidator)
    const values = { audience: input.audience ?? 'team', body: input.body }
    const result = await addShopOrderComment(
      {
        shopId: ctx.shop.id,
        shopOrderNumber: String(ctx.params.shopOrderNumber),
        ...values,
      },
      {
        actor: sellerActor(ctx),
        idempotency: idempotencyScope(ctx, 'addShopOrderComment', values),
        present: (comment) => ({ data: addedCommentJson(comment) }),
      }
    )
    return sendIdempotent(ctx, result)
  }
}
