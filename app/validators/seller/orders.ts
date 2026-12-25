import vine from '@vinejs/vine'
import { DomainError } from '#exceptions/domain_error'
import { DELIVERY_FAILURE_REASONS } from '#modules/orders/domain/delivery_failure_reason'
import { SHOP_ORDER_REJECTION_REASONS } from '#modules/orders/domain/shop_order_rejection_reason'
import { CART_LIMITS, ORDER_LIMITS } from '#shared/constants/limits'
import { ORDER_COMMENT_AUDIENCES } from '#shared/orders/order_comment'
import { FULFILLMENT_EVENTS, type FulfillmentEvent } from '#shared/orders/fulfillment_events'
import { blankToNull, clearableNfcText, nfcText } from '#validators/support/nfc_text'

/*
 * `rejectShopOrder` (docs/06 §13.5; `RejectShopOrderRequest` in openapi.yaml; 05 §6.1;
 * 02 J-12 steps 5 and 6; R1-S part 6b-i). The members are the whole input: anything
 * else, `shop_id` included, is refused with `unknown_field` before this runs
 * (`assertKnownMembers`, T-SEC-003). `acceptShopOrder` and `recordPhoneConfirmation` take
 * no body.
 *
 * - `scope`: `all` rejects every remaining unit; `items` rejects the units `items` names and
 *   keeps the rest. The controller answers `scope: "items"` without items 422 `required`, and
 *   `items` with `all` 422 `not_allowed`, both on `items`.
 * - `reason`: one of the four of `shop_orders_rejection_reason_check` (04a §11.2).
 * - `note`: optional NFC text of at most 500 characters, a blank is no note; it is kept
 *   permanently in the `shop_order.rejected` event (04a §11.4) and never sent to the
 *   customer.
 * - `items`: the lines of an item-level rejection, each a line of this shop order and a
 *   quantity of at least 1, at most as many as a cart holds (`CART_LIMITS.maxLines`); the action
 *   checks the units left on the line and that it is this shop order's.
 */
export const REJECT_SHOP_ORDER_MEMBERS = ['scope', 'items', 'reason', 'note'] as const
export const REJECT_ITEM_MEMBERS = ['order_item_id', 'quantity'] as const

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
    .maxLength(CART_LIMITS.maxLines)
    .optional(),
})

/*
 * `recordFulfillmentEvent` (docs/06 §13.5; `FulfillmentEventRequest` in openapi.yaml; 05
 * §6.3, §5.8; 01 FR-FUL-001 to FR-FUL-003; R1-S part 6d). The members are the whole
 * input (`assertKnownMembers`, T-SEC-003), so a client that sends `delivered_at` is
 * refused with `unknown_field` (02 J-13 "Validation").
 *
 * - `event`: one of the seven vendor events.
 * - `courier_name` (2 to 80 characters, free text in R1), `tracking_number` (3 to 64) and
 *   `tracking_url` (https only, at most 500): the lengths and the scheme of
 *   `shipments_courier_name_check`, `shipments_tracking_number_check` and
 *   `shipments_tracking_url_check` (04a §11.5). A blank optional field is no value.
 * - `failure_reason`: one of the four of `shipment_events_reason_check` (04a §11.6).
 * - `note`: optional NFC text of at most 500 characters (`shipment_events_note_check`),
 *   kept for the record's life on the event, so never contact data (04 §19.1).
 * - `items`: the return-to-origin restock lines (05 §5.8), checked by the action.
 *
 * Which members go with which event is `assertFulfillmentEventFields` below.
 */
export const FULFILLMENT_EVENT_MEMBERS = [
  'event',
  'courier_name',
  'tracking_number',
  'tracking_url',
  'failure_reason',
  'note',
  'items',
] as const

// The members of each `items[]` line (`returned_to_origin`); any other is `unknown_field`.
export const FULFILLMENT_ITEM_MEMBERS = ['order_item_id', 'restock_quantity'] as const

const TRACKING_URL_MAX = 500

// An absolute https link (`shipments_tracking_url_check`: `^https://`, at most 500 characters).
const httpsUrl = vine.createRule((value, _options, field) => {
  if (typeof value !== 'string') return
  let valid = value.length <= TRACKING_URL_MAX && /^https:\/\/\S+$/.test(value)
  if (valid) {
    try {
      const url = new URL(value)
      valid = url.protocol === 'https:' && url.hostname.includes('.')
    } catch {
      valid = false
    }
  }
  if (!valid) field.report('Enter a link that starts with https://.', 'https_url', field)
})

export const recordFulfillmentEventValidator = vine.create({
  event: vine.enum(FULFILLMENT_EVENTS),
  courier_name: nfcText({ min: 2, max: 80 }).nullable().optional(),
  tracking_number: clearableNfcText({ min: 3, max: 64 }).nullable().optional(),
  tracking_url: vine.string().trim().use(blankToNull()).use(httpsUrl()).nullable().optional(),
  failure_reason: vine.enum(DELIVERY_FAILURE_REASONS).nullable().optional(),
  note: clearableNfcText({ min: 1, max: ORDER_LIMITS.fulfillmentNote }).nullable().optional(),
  items: vine
    .array(
      vine.object({
        order_item_id: vine.string().uuid(),
        restock_quantity: vine.number({ strict: true }).withoutDecimals().min(0),
      })
    )
    .minLength(1)
    .optional(),
})

const EVENT_FIELDS: Record<FulfillmentEvent, readonly string[]> = {
  packed: [],
  shipped: ['courier_name', 'tracking_number', 'tracking_url'],
  delivered: [],
  delivery_failed: ['failure_reason'],
  reattempt: [],
  returning: [],
  returned_to_origin: ['items'],
}

const REQUIRED_FIELDS: Partial<Record<FulfillmentEvent, string>> = {
  shipped: 'courier_name',
  delivery_failed: 'failure_reason',
  returned_to_origin: 'items',
}

/*
 * The members each event takes (openapi `FulfillmentEventRequest`): `shipped` needs
 * `courier_name` and may carry the tracking number and link; `delivery_failed` needs
 * `failure_reason`; `returned_to_origin` needs `items`. A detail member sent with
 * another event is 422 `not_allowed` on it [Assumption; openapi, 06 §13.5 and 05 §6.3
 * do not say], a missing one 422 `required`; `note` goes with any event. A null member
 * counts as not sent.
 */
export function assertFulfillmentEventFields(input: {
  event: FulfillmentEvent
  courier_name?: string | null
  tracking_number?: string | null
  tracking_url?: string | null
  failure_reason?: string | null
  items?: unknown[]
}) {
  const sent = new Set(
    (
      ['courier_name', 'tracking_number', 'tracking_url', 'failure_reason', 'items'] as const
    ).filter((member) => input[member] !== undefined && input[member] !== null)
  )
  const errors: { field: string; code: string; message: string }[] = []
  const required = REQUIRED_FIELDS[input.event]
  if (required && !sent.has(required as never)) {
    errors.push({ field: required, code: 'required', message: 'This field is required.' })
  }
  for (const member of sent) {
    if (!EVENT_FIELDS[input.event].includes(member)) {
      errors.push({
        field: member,
        code: 'not_allowed',
        message: 'This field does not go with this step.',
      })
    }
  }
  if (errors.length > 0) {
    throw new DomainError('VALIDATION_FAILED', { detail: 'Some fields need attention.', errors })
  }
}

/*
 * `recordCodCollection` (docs/06 §13.5; `CodCollectionRequest` in openapi.yaml; 05 §6.5;
 * R1-S part 6d-ii). The members are the whole input (`assertKnownMembers`, T-SEC-003).
 *
 * - `outcome`: `collected` or `not_collected`.
 * - `amount_minor`: required with `collected` and must equal the amount due, which the
 *   action checks (422 `amount_mismatch`); not allowed with `not_collected` [Assumption;
 *   06 §13.5 does not say], since no cash changed hands.
 * - `note`: optional NFC text of at most 500 characters, kept as the audit row's
 *   reason and never shown to the customer.
 */
export const COD_COLLECTION_MEMBERS = ['outcome', 'amount_minor', 'note'] as const

export const recordCodCollectionValidator = vine.create({
  outcome: vine.enum(['collected', 'not_collected'] as const),
  amount_minor: vine.number({ strict: true }).withoutDecimals().min(1).nullable().optional(),
  note: clearableNfcText({ min: 1, max: ORDER_LIMITS.codNote }).nullable().optional(),
})

export function assertCodCollectionFields(input: {
  outcome: 'collected' | 'not_collected'
  amount_minor?: number | null
}) {
  const sent = input.amount_minor !== undefined && input.amount_minor !== null
  if (input.outcome === 'collected' && !sent) {
    throw new DomainError('VALIDATION_FAILED', {
      detail: 'Some fields need attention.',
      errors: [{ field: 'amount_minor', code: 'required', message: 'This field is required.' }],
    })
  }
  if (input.outcome === 'not_collected' && sent) {
    throw new DomainError('VALIDATION_FAILED', {
      detail: 'Some fields need attention.',
      errors: [
        {
          field: 'amount_minor',
          code: 'not_allowed',
          message: 'No amount goes with cash that was not collected.',
        },
      ],
    })
  }
}

/*
 * `addShopOrderComment` (proposed; docs/06 §13.5; `AddShopOrderCommentRequest` in openapi.yaml;
 * vendor workspace part V4b). The members are the whole input (`assertKnownMembers`, T-SEC-003).
 *
 * - `audience`: `team`, which it is when left out, so a comment is shown to the courier only by a
 *   request that says so; or `courier`.
 * - `body`: NFC text of 1 to 500 characters.
 */
export const ADD_COMMENT_MEMBERS = ['audience', 'body'] as const

export const addShopOrderCommentValidator = vine.create({
  audience: vine.enum(ORDER_COMMENT_AUDIENCES).optional(),
  body: nfcText({ min: 1, max: ORDER_LIMITS.comment }),
})
