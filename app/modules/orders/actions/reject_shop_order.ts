import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { DomainError, InvalidStateTransition } from '#exceptions/domain_error'
import { recordAudit } from '#modules/audit/actions/record_audit'
import { releaseForOrderItems } from '#modules/inventory/actions/release_for_order_items'
import { cancelCodPayment } from '#modules/payments/actions/cancel_cod_payment'
import { reduceCodPayment } from '#modules/payments/actions/reduce_cod_payment'
import type { Actor } from '#modules/platform/actor'
import { idempotentTx, type IdempotencyScope } from '#modules/platform/idempotency'
import { sendJob } from '#modules/platform/jobs'
import { allowedTargets, assertTransition } from '#modules/platform/state_machine'
import { amountOfUnits } from '#modules/pricing/queries'
import { moveToAccepted } from '#modules/orders/actions/accept_shop_order'
import { conflict, lockShipmentChain } from '#modules/orders/actions/book_courier_shipment'
import { recomputeOrderStatus } from '#modules/orders/actions/recompute_order_status'
import type { ShopOrderRejectionReason } from '#modules/orders/domain/shop_order_rejection_reason'
import { SHOP_ORDER } from '#modules/orders/domain/shop_order_machine'
import { shopOrderOutcome, type ShopOrderOutcome } from '#modules/orders/queries'

/*
 * `rejectShopOrder` (docs/06 §13.5, docs/05 §3.6, §6.1, §8.7; 02 J-12 steps 5 and 6; 01
 * AC-FR-ORD-003-3): the vendor rejects every remaining unit of the shop order (`items`
 * null, `scope: "all"`; R1-S part 6b-i) or some units of some lines (`scope: "items"`;
 * 12 §9 "Order handling"), with a reason, in one request transaction behind its
 * idempotency key (⚷). Items that cover every remaining unit are a whole rejection. Locks
 * follow docs/05 §4.4: the parent order (3), the shop order (4), the live shipment (5), the
 * COD payment (6), then the stock rows by `variant_id` (7) and the reservations (8).
 *
 * It works from `awaiting_acceptance` and from `accepted`, when the live shipment must
 * still be `pending` or `packed`: once a courier booking is requested, or the parcel has
 * left, the rejection answers 409 `INVALID_STATE_TRANSITION` until the booking is
 * cancelled (05 §6.3 "Rejection after booking"), so `cod_amount_minor` and the
 * `shipment_items` rows stay true. The 409 says `current_status` of the shop order, as 06
 * §5.1 defines it, and why in its `detail`: cancel the booking while the parcel is not yet
 * picked up, else that the parcel has shipped.
 *
 * Whole: the shop order's compare-and-set to `rejected`, setting `rejection_reason` and
 * `rejected_at`; every line's `rejected_quantity` set to its remaining units; the COD
 * payment `awaiting_collection → cancelled` (`cancelCodPayment`; refunds are R1.1's); every
 * reservation released (`on_hand` unchanged); the event `shop_order.rejected`, whose `from`
 * tells a late rejection for the shop's metrics; the audit row `shop_order.reject`. A manual
 * shipment of a rejected shop order keeps its last state, and the seller's pages show it as
 * no parcel (05 §6.3).
 *
 * Some items: each named line's `rejected_quantity` goes up by its units; the COD payment
 * goes down by their part of the line (`A(k + r) − A(k)`, 05 §3.2), the delivery fee
 * unchanged; their reservations are split and released (05 §5.5 "Partial release"); a shop
 * order that awaited acceptance is `accepted` for the rest, as `acceptShopOrder` does it;
 * the event `shop_order.items_rejected` names the lines and units; the audit row
 * `shop_order.reject_items`. `rejection_reason` stays null: it is a rejected shop order's.
 *
 * Both write the reason and the vendor's optional note in the event the customer sees as a
 * type and a time only (the note is kept for the record, never in an email or the audit row,
 * 04a §11.4), recompute the parent's status, and send the customer's email as a job in the
 * same transaction.
 */
// The live shipment states in which an accepted shop order can still be rejected (05 §6.1).
const REJECTABLE_SHIPMENTS: ReadonlySet<string> = new Set(['pending', 'packed'])

// The booking states before the pickup (05 §6.3): the vendor cancels the booking first, which may wait
// for the courier's answer while its outcome is unknown.
const OPEN_BOOKINGS: ReadonlySet<string> = new Set([
  'booking_requested',
  'booked',
  'booking_failed',
  'needs_reconciliation',
])

// What the vendor can do about a refused late rejection, by the shipment's state.
function refusalDetail(shipmentStatus: string | null) {
  if (shipmentStatus === null) return 'This order has no parcel, so it cannot be rejected now.'
  if (OPEN_BOOKINGS.has(shipmentStatus)) {
    return 'Cancel the courier booking before rejecting this order.'
  }
  return 'This order has already shipped, so it can no longer be rejected.'
}

type Line = {
  id: string
  quantity: number
  rejected_quantity: number
  cancelled_quantity: number
  returned_quantity: number
  line_total_minor: string | number
}

// The units taken off a line before now, and those it still keeps (05 §3.2).
const goneOf = (line: Line) =>
  line.rejected_quantity + line.cancelled_quantity + line.returned_quantity
const keptOf = (line: Line) => line.quantity - goneOf(line)

type Rejected = { line: Line; quantity: number }

/*
 * The units to reject, in the order of the lines: what `items` names, or every kept unit. A named
 * line that is not a line of this shop order (another shop's, or none) is 404 `NOT_FOUND`
 * (T-SEC-001 case (c)); then, as 422 `VALIDATION_FAILED` with every problem: a line named twice,
 * and more units than the line still keeps.
 */
function unitsToReject(
  lines: Line[],
  items: { orderItemId: string; quantity: number }[] | null
): Rejected[] {
  if (items === null) {
    return lines.map((line) => ({ line, quantity: keptOf(line) })).filter((one) => one.quantity > 0)
  }
  const byId = new Map(lines.map((line) => [line.id, line]))
  if (items.some((item) => !byId.has(item.orderItemId))) throw new DomainError('NOT_FOUND')
  const errors: { field: string; code: string; message: string }[] = []
  const wanted = new Map<string, number>()
  items.forEach((item, index) => {
    const kept = keptOf(byId.get(item.orderItemId)!)
    if (wanted.has(item.orderItemId)) {
      errors.push({
        field: `items.${index}.order_item_id`,
        code: 'duplicate',
        message: 'This line is named twice.',
      })
    } else if (item.quantity > kept) {
      errors.push({
        field: `items.${index}.quantity`,
        code: 'max',
        message:
          kept === 0
            ? 'No units of this line are left to reject.'
            : `At most ${kept} units of this line can be rejected.`,
      })
    }
    wanted.set(item.orderItemId, item.quantity)
  })
  if (errors.length > 0) {
    throw new DomainError('VALIDATION_FAILED', { detail: 'Some fields need attention.', errors })
  }
  return lines
    .filter((line) => wanted.has(line.id))
    .map((line) => ({ line, quantity: wanted.get(line.id)! }))
}

// What the rejected units take off their lines: `A(k + r) − A(k)` summed (05 §3.2, §3.6).
const amountOff = (rejected: Rejected[]) =>
  rejected.reduce((sum, { line, quantity }) => {
    const priced = { lineTotalMinor: Number(line.line_total_minor), quantity: line.quantity }
    const gone = goneOf(line)
    return sum + amountOfUnits(priced, gone + quantity) - amountOfUnits(priced, gone)
  }, 0)

type Chain = Awaited<ReturnType<typeof lockShipmentChain>>
type Reasoned = { reason: ShopOrderRejectionReason; note: string | null }

export async function rejectShopOrder<T>(
  command: Reasoned & {
    shopId: string
    shopOrderNumber: string
    // The units of each line to reject, at least one line; null rejects the whole shop order.
    items: { orderItemId: string; quantity: number }[] | null
  },
  context: {
    actor: Actor
    idempotency: IdempotencyScope | null
    present: (outcome: ShopOrderOutcome) => T
  }
) {
  const { actor } = context
  return idempotentTx(context.idempotency, async (trx) => {
    const chain = await lockShipmentChain(trx, command.shopOrderNumber, command.shopId)
    const { order, shopOrder, shipment } = chain
    const from: string = shopOrder.status
    // `rejected` can be reached from the same states as a rejection of some items (05 §6.1).
    assertTransition(SHOP_ORDER, shopOrder.status, 'rejected')
    if (from === 'accepted' && (!shipment || !REJECTABLE_SHIPMENTS.has(shipment.status))) {
      // `current_status` is the shop order's (06 §5.1); the shipment is why, in the detail.
      throw conflict(from, refusalDetail(shipment?.status ?? null))
    }
    const lines: Line[] = await trx
      .from('order_items')
      .where('shop_order_id', shopOrder.id)
      .orderBy('id', 'asc')
      .select(
        'id',
        'quantity',
        'rejected_quantity',
        'cancelled_quantity',
        'returned_quantity',
        'line_total_minor'
      )
    const rejected = unitsToReject(lines, command.items)
    const left = lines.reduce((sum, line) => sum + keptOf(line), 0)
    const whole = rejected.reduce((sum, one) => sum + one.quantity, 0) === left

    for (const { line, quantity } of rejected) {
      await trx
        .from('order_items')
        .where('id', line.id)
        .update({
          rejected_quantity: trx.raw('rejected_quantity + ?', [quantity]),
          updated_at: trx.raw('now()'),
        })
    }
    const eventId = whole
      ? await rejectWhole(trx, chain, command, actor)
      : await rejectSome(trx, chain, command, rejected, actor)
    await releaseForOrderItems(trx, {
      shopId: command.shopId,
      // A line rejected to its last unit gives back all it holds; another is split (05 §5.5).
      lines: rejected.map(({ line, quantity }) =>
        quantity === keptOf(line) ? { orderItemId: line.id } : { orderItemId: line.id, quantity }
      ),
      reason: 'rejected_by_shop',
      actorUserId: actor.userId,
      requestId: actor.requestId,
    })
    await recomputeOrderStatus(trx, order, actor)
    const ids = { shop_order_id: shopOrder.id, request_id: actor.requestId, causation_id: null }
    await sendJob(
      trx,
      'notifications.dispatch',
      whole
        ? { event: 'shop_order.rejected', ...ids }
        : { event: 'shop_order.items_rejected', order_event_id: eventId, ...ids }
    )
    return {
      status: 200,
      body: context.present(await shopOrderOutcome(shopOrder.id, { client: trx })),
    }
  })
}

// The shop order's event, which holds the vendor's note; answers its ID.
async function recordEvent(
  trx: TransactionClientContract,
  { order, shopOrder }: Chain,
  type: 'shop_order.rejected' | 'shop_order.items_rejected',
  data: Record<string, unknown>,
  { reason, note }: Reasoned,
  actor: Actor
): Promise<string> {
  const [event] = await trx
    .table('order_events')
    .insert({
      order_id: order.id,
      shop_order_id: shopOrder.id,
      type,
      visibility: 'customer',
      data: JSON.stringify({ ...data, reason, ...(note === null ? {} : { note }) }),
      actor_type: actor.type,
      actor_user_id: actor.userId,
    })
    .returning('id')
  return String(event.id)
}

const auditOf = (shopOrder: Chain['shopOrder'], actor: Actor) => ({
  actorType: actor.type,
  actorUserId: actor.userId,
  actorRole: actor.role,
  requestId: actor.requestId,
  ipHash: actor.ipHash ?? null,
  subjectType: 'shop_order',
  subjectId: shopOrder.id as string,
  shopId: shopOrder.shop_id as string,
})

async function rejectWhole(
  trx: TransactionClientContract,
  chain: Chain,
  reasoned: Reasoned,
  actor: Actor
): Promise<string> {
  const { shopOrder } = chain
  const from: string = shopOrder.status
  const moved = await trx
    .from('shop_orders')
    .where({ id: shopOrder.id, shop_id: shopOrder.shop_id, status: from })
    .update({
      status: 'rejected',
      rejection_reason: reasoned.reason,
      rejected_at: trx.raw('now()'),
      version: trx.raw('version + 1'),
      updated_at: trx.raw('now()'),
    })
    .returning('id')
  if (moved.length !== 1) {
    throw new InvalidStateTransition(from, allowedTargets(SHOP_ORDER, shopOrder.status))
  }
  await cancelCodPayment(trx, shopOrder.id)
  await recordAudit(trx, {
    ...auditOf(shopOrder, actor),
    action: 'shop_order.reject',
    changes: { status: { from, to: 'rejected' }, rejection_reason: reasoned.reason },
  })
  return recordEvent(trx, chain, 'shop_order.rejected', { from, to: 'rejected' }, reasoned, actor)
}

async function rejectSome(
  trx: TransactionClientContract,
  chain: Chain,
  reasoned: Reasoned,
  rejected: Rejected[],
  actor: Actor
): Promise<string> {
  const { shopOrder } = chain
  const amountMinor = amountOff(rejected)
  const codAmountMinor = await reduceCodPayment(trx, shopOrder.id, amountMinor)
  const items = rejected.map(({ line, quantity }) => ({ order_item_id: line.id, quantity }))
  const eventId = await recordEvent(
    trx,
    chain,
    'shop_order.items_rejected',
    { items },
    reasoned,
    actor
  )
  await recordAudit(trx, {
    ...auditOf(shopOrder, actor),
    action: 'shop_order.reject_items',
    changes: {
      items,
      reason: reasoned.reason,
      cod_amount_minor: { from: codAmountMinor + amountMinor, to: codAmountMinor },
    },
  })
  if (shopOrder.status === 'awaiting_acceptance') {
    await moveToAccepted(trx, chain, actor)
    return eventId
  }
  // Still `accepted`: the compare-and-set moves only the version, for whoever read the lines.
  const touched = await trx
    .from('shop_orders')
    .where({ id: shopOrder.id, shop_id: shopOrder.shop_id, status: 'accepted' })
    .update({ version: trx.raw('version + 1'), updated_at: trx.raw('now()') })
    .returning('id')
  if (touched.length !== 1) {
    throw new InvalidStateTransition(shopOrder.status, allowedTargets(SHOP_ORDER, shopOrder.status))
  }
  return eventId
}
