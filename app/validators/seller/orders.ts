import vine from '@vinejs/vine'
import { SHOP_ORDER_REJECTION_REASONS } from '#modules/orders/domain/shop_order_rejection_reason'
import { ORDER_LIMITS } from '#shared/constants/limits'
import { clearableNfcText } from '#validators/support/nfc_text'

/*
 * `rejectShopOrder` (docs/06 §13.5; `RejectShopOrderRequest` in openapi.yaml; 05 §6.1;
 * 02 J-12 steps 5 and 6; R1-S part 6b-i). The members are the whole input: anything
 * else, `shop_id` included, is refused with `unknown_field` before this runs
 * (`assertKnownMembers`, T-SEC-003). `acceptShopOrder` and `recordPhoneConfirmation` take
 * no body.
 *
 * - `scope`: `all` rejects every remaining unit. `items`, which rejects some lines or
 *   units and keeps the rest, is part of the contract but waits until after the launch
 *   (01 §5.5: FR-ORD-003 partly); the controller answers it 422 `not_available` on
 *   `scope`, and `items` with `all` is 422 `not_allowed` on `items`.
 * - `reason`: one of the four of `shop_orders_rejection_reason_check` (04a §11.2).
 * - `note`: optional NFC text of at most 500 characters, a blank is no note; it is kept
 *   permanently in the `shop_order.rejected` event (04a §11.4) and never sent to the
 *   customer.
 * - `items`: the lines of an item-level rejection, each a line of this shop order and a
 *   quantity of at least 1; the quantity rules and the line's ownership are checked
 *   by the action that builds it.
 */
export const REJECT_SHOP_ORDER_MEMBERS = ['scope', 'items', 'reason', 'note'] as const

export const rejectShopOrderValidator = vine.create({
  scope: vine.enum(['all', 'items'] as const),
  reason: vine.enum(SHOP_ORDER_REJECTION_REASONS),
  note: clearableNfcText({ min: 1, max: ORDER_LIMITS.rejectionNote }).nullable().optional(),
  items: vine
    .array(
      vine.object({
        order_item_id: vine.string().uuid(),
        quantity: vine.number({ strict: true }).withoutDecimals().min(1),
      })
    )
    .optional(),
})
