import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { DomainError } from '#exceptions/domain_error'
import { recordAudit } from '#modules/audit/actions/record_audit'
import { consumeForShipment } from '#modules/inventory/actions/consume_for_shipment'
import { restockReturnedUnits } from '#modules/inventory/actions/restock_returned_units'
import { markCodNotCollected } from '#modules/payments/actions/record_cod_outcome'
import type { Actor } from '#modules/platform/actor'
import { idempotentTx, type IdempotencyScope } from '#modules/platform/idempotency'
import { sendJob } from '#modules/platform/jobs'
import { settingIn } from '#modules/platform/settings'
import { assertTransition } from '#modules/platform/state_machine'
import {
  conflict,
  dispatchHold,
  lockShipmentChain,
} from '#modules/orders/actions/book_courier_shipment'
import { recomputeOrderStatus } from '#modules/orders/actions/recompute_order_status'
import { remindCodOutcome } from '#modules/orders/actions/remind_cod_outcome'
import type { DeliveryFailureReason } from '#modules/orders/domain/delivery_failure_reason'
import { MANUAL_SHIPMENT } from '#modules/orders/domain/shipment_machine'
import type { ShipmentStatus } from '#modules/orders/domain/shipment_status'
import { shipmentById, type ShipmentView } from '#modules/orders/queries'
import {
  EVENT_TARGET,
  fulfillmentEventsFrom,
  MAX_DELIVERY_ATTEMPTS,
  type FulfillmentEvent,
} from '#shared/orders/fulfillment_events'

/*
 * `recordFulfillmentEvent` (docs/06 §13.5, §14.6; docs/05 §6.3 manual path; 01
 * FR-FUL-001, FR-FUL-002; 02 J-12 steps 7 and 8, J-13; R1-S part 6d-i): the shop
 * records what happened to its parcel, one row of the 05 §6.3 Shipment table per
 * request, in one request transaction behind its idempotency key (⚷).
 *
 * Locks follow docs/05 §4.4: the parent order (3), the shop order (4) and its live
 * shipment (5) through `lockShipmentChain`, then the COD payment (6), then, for
 * `shipped`, the stock rows and reservations (7, 8) inside `consumeForShipment`, and for
 * `returned_to_origin` the stock rows (7) inside `restockReturnedUnits`. Each shipment
 * change is a compare-and-set on its status and, but for `returned_to_origin`, on the
 * manual path (`logistics_account_id IS NULL`), bumping `version`; the shop order's
 * `version` moves with it, as 06 §14.6 shows. The shop order is looked up in the caller's shop among
 * those that reached `awaiting_acceptance`, so anything else is 404 (T-SEC-001).
 *
 * - `packed`: the step only; `packed` again is a 200 that changes nothing.
 * - `shipped`: refused while the dispatch rule holds the order (OD-57; a guest order
 *   still `pending`, `dispatchHold`; the 409 lists `packed` when it is still allowed). Writes `shipment_items` for every line
 *   with kept units and consumes their `committed` reservations with `ship` movements
 *   (05 §5.6, `consumeForShipment`; any line it cannot consume rolls the whole request
 *   back as 409), sets the courier and tracking fields, `shipped_at` and
 *   `attempt_count = 1`.
 * - `shipped` on a `shipped` parcel: the tracking correction (06 §13.8, proposed). The
 *   three fields are replaced as sent (an omitted one is cleared), with an event row
 *   whose note says so and the audit row `shipment.update_tracking`; the same values
 *   again are a 200 that changes nothing. Stock, `shipped_at` and the attempts stay.
 * - `delivered`: `delivered_at = now()` (the client never sends it, AC-J13 step 2) and
 *   `return_window_ends_at = delivered_at + return_window_days`, the setting read in this
 *   transaction and stored for good (04a §11.5). No ledger posting in R1-S (05 §7.3).
 *   `next_steps` names `record_cod_collection` while the COD payment awaits collection,
 *   and `orders.cod_outcome_reminder` is sent for 24 hours later (`remindCodOutcome`,
 *   R1-S part 6e-ii).
 * - `delivery_failed` with its reason (`shipment_events.reason_code`); `reattempt` back
 *   to `shipped` with `attempt_count + 1` while fewer than `MAX_DELIVERY_ATTEMPTS` were
 *   made; `returning` to send the parcel back.
 * - While the COD payment is `collected`, `delivery_failed` and `returning` are refused:
 *   cash recorded at the door means the parcel was handed over (05 §6.3, T-FUL-004).
 * - A booked parcel's progress is the courier's (OD-56), so these events are refused
 *   on it, but for `returned_to_origin`.
 * - `returned_to_origin` (R1-S part 6d-ii; 05 §5.8, §6.3; 01 FR-FUL-003): from
 *   `returning`, on either path, refused while the COD payment is `collected`. `items[]`
 *   names every line the parcel carried (`shipment_items`) once, each with a
 *   `restock_quantity` from 0 to the units it carried, and a `note` is required when any
 *   unit is not restocked; a line of another shop order is 404, the rest 422
 *   (`checkRestock`). In the same transaction: the resaleable units back on the shelf
 *   (`restockReturnedUnits`, `rto_restock` movements), the shop order `accepted →
 *   cancelled` with `undeliverable` and each line's remaining units `cancelled_quantity`
 *   (05 §3.6), the COD payment `awaiting_collection →
 *   not_collected` (left as it is when the shop already recorded `not_collected`,
 *   `markCodNotCollected`), the parent order recomputed, the customer's
 *   `shop_order.cancelled` event and the audit row `shop_order.cancel` beside the
 *   shipment's. Nothing posts to the ledger, since nothing was posted before delivery.
 *
 * Every refusal is 409 `INVALID_STATE_TRANSITION` with the shipment's (or, before
 * acceptance and after the order ended, the shop order's) status, `allowed_events` from
 * `fulfillmentEventsFrom` and a `detail`. Each recorded step writes one `shipment_events`
 * row (actor `shop_member`, the shop's `note` if any), one `order_events` row the
 * customer sees (`shipment.<event>` with `{from, to}` and the event's details, never the
 * note; 04a §11.4) and one audit row (`shipment.pack`, `shipment.ship`,
 * `shipment.update_tracking`, `shipment.deliver`, `shipment.delivery_fail`,
 * `shipment.reattempt`, `shipment.return_start`). The shop order's status does not
 * change, so the parent order is not recomputed. Each step but `packed` and
 * `returned_to_origin` sends `notifications.dispatch` (`shipment.updated`, naming its
 * `shipment_events` row) in the transaction for the customer's email, and the return sends
 * `shop_order.cancelled` (R1-S part 6d-iii). The caller has checked `shop.orders.process` and the `orders_process`
 * gate (07 §4.4).
 */
export type FulfillmentEventCommand = {
  shopId: string
  shopOrderNumber: string
  event: FulfillmentEvent
  courierName: string | null
  trackingNumber: string | null
  trackingUrl: string | null
  failureReason: DeliveryFailureReason | null
  note: string | null
  // `returned_to_origin`: the units of each line the parcel carried that can be sold again.
  items: { orderItemId: string; restockQuantity: number }[] | null
}

export type FulfillmentOutcome = {
  shopOrder: { number: string; status: string; version: number }
  shipment: ShipmentView
  nextSteps: string[]
}

const AUDIT_ACTION: Record<FulfillmentEvent, string> = {
  packed: 'shipment.pack',
  shipped: 'shipment.ship',
  delivered: 'shipment.deliver',
  delivery_failed: 'shipment.delivery_fail',
  reattempt: 'shipment.reattempt',
  returning: 'shipment.return_start',
  returned_to_origin: 'shipment.return_to_origin',
}

const CORRECTION_NOTE = 'tracking corrected'

// A 409 with the events the parcel allows now, as `InvalidStateTransition` gives them.
function refused(current: string, allowed: string[], detail: string) {
  return new DomainError('INVALID_STATE_TRANSITION', {
    detail,
    extensions: { current_status: current, allowed_events: allowed },
  })
}

function refusalDetail(
  event: FulfillmentEvent,
  parcel: { status: string; courierPath: boolean; codCollected: boolean }
) {
  const { status, codCollected } = parcel
  if (event === 'returned_to_origin') {
    if (codCollected) {
      return 'Cash is recorded as collected for this parcel, so it cannot come back. Contact support if the collection was recorded by mistake.'
    }
    if (status === 'delivered') return 'This parcel is already delivered.'
    if (status === 'returned_to_origin') return 'This parcel is already back at the shop.'
    return parcel.courierPath
      ? 'Record that the parcel came back once Nepal Can Move returns it to you.'
      : 'Send the parcel back to the shop first, then record that it came back.'
  }
  if (parcel.courierPath) {
    return 'Nepal Can Move reports this parcel’s progress, so it is not recorded here.'
  }
  if (codCollected && (event === 'delivery_failed' || event === 'returning')) {
    return 'Cash is recorded as collected for this parcel. Record it as delivered, or contact support if the collection was recorded by mistake.'
  }
  if (event === 'reattempt' && status === 'delivery_failed') {
    return `This parcel has had ${MAX_DELIVERY_ATTEMPTS} delivery attempts, the most allowed. Send it back to the shop.`
  }
  if (status === 'delivered') return 'This parcel is already delivered.'
  return 'This step does not follow from where the parcel is now.'
}

export async function recordFulfillmentEvent<T>(
  command: FulfillmentEventCommand,
  context: {
    actor: Actor
    idempotency: IdempotencyScope | null
    present: (outcome: FulfillmentOutcome) => T
  }
) {
  const { actor } = context
  return idempotentTx(context.idempotency, async (trx) => {
    const { order, shopOrder, shipment } = await lockShipmentChain(
      trx,
      command.shopOrderNumber,
      command.shopId
    )
    if (shopOrder.status !== 'accepted') {
      throw conflict(
        shopOrder.status,
        shopOrder.status === 'awaiting_acceptance'
          ? 'Accept the order before recording its parcel.'
          : 'This order is closed, so its parcel cannot change.'
      )
    }
    if (!shipment) throw conflict(shopOrder.status, 'This order has no parcel.')
    const cod = await trx
      .from('payments')
      .where({ shop_order_id: shopOrder.id, method: 'cod' })
      .forUpdate()
      .first()
    const from = shipment.status as ShipmentStatus
    const parcel = {
      status: from,
      courierPath: shipment.logistics_account_id !== null,
      codCollected: cod?.status === 'collected',
      attemptCount: Number(shipment.attempt_count),
    }
    const allowed = fulfillmentEventsFrom(parcel)
    const finish = async () => {
      const view = (await shipmentById(trx, shipment.id))!
      const head = await trx
        .from('shop_orders')
        .where('id', shopOrder.id)
        .select('number', 'status', 'version')
        .first()
      const nextSteps =
        view.status === 'delivered' && cod?.status === 'awaiting_collection'
          ? ['record_cod_collection']
          : []
      return {
        status: 200,
        body: context.present({
          shopOrder: { number: head.number, status: head.status, version: Number(head.version) },
          shipment: view,
          nextSteps,
        }),
      }
    }

    // A repeated `packed` changes nothing (05 §6.3: "CAS no-op if already packed").
    if (command.event === 'packed' && from === 'packed') return finish()
    if (!allowed.includes(command.event)) {
      throw refused(from, allowed, refusalDetail(command.event, parcel))
    }
    const to = EVENT_TARGET[command.event] as ShipmentStatus
    assertTransition(MANUAL_SHIPMENT, from, to)

    const tracking = {
      courier_name: command.courierName,
      tracking_number: command.trackingNumber,
      tracking_url: command.trackingUrl,
    }
    const correction = command.event === 'shipped' && from === 'shipped'
    let patch: Record<string, unknown> = {}
    let eventData: Record<string, unknown> = { from, to }
    let auditChanges: Record<string, unknown> = { status: { from, to } }
    switch (command.event) {
      case 'shipped':
        if (correction) {
          const before = {
            courier_name: shipment.courier_name,
            tracking_number: shipment.tracking_number,
            tracking_url: shipment.tracking_url,
          }
          if (
            before.courier_name === tracking.courier_name &&
            before.tracking_number === tracking.tracking_number &&
            before.tracking_url === tracking.tracking_url
          ) {
            return finish()
          }
          patch = tracking
          eventData = tracking
          auditChanges = { tracking: { from: before, to: tracking } }
        } else {
          // Under the dispatch rule the parcel may still be packed: the 409 says so.
          const stayed = allowed.filter((event) => event !== 'shipped')
          const hold = dispatchHold(order, 'ship')
          if (hold !== null) throw refused(from, stayed, hold)
          await consumeKeptUnits(
            trx,
            command.shopId,
            shopOrder.id,
            shipment.id,
            actor,
            from,
            stayed
          )
          patch = {
            ...tracking,
            shipped_at: trx.raw('now()'),
            attempt_count: 1,
          }
          eventData = { from, to, ...tracking }
          auditChanges = { status: { from, to }, ...tracking }
        }
        break
      case 'delivered': {
        const days = Number(await settingIn(trx, 'return_window_days', 7))
        // Never before `shipped_at` (`shipments_delivered_check`): a shipped request that
        // committed after this transaction began set it later than this transaction's now().
        patch = {
          delivered_at: trx.raw('greatest(now(), shipped_at)'),
          return_window_ends_at: trx.raw(`greatest(now(), shipped_at) + make_interval(days => ?)`, [
            days,
          ]),
        }
        break
      }
      case 'delivery_failed':
        eventData = { from, to, reason: command.failureReason, attempt: parcel.attemptCount }
        auditChanges = { status: { from, to }, reason: command.failureReason }
        break
      case 'reattempt':
        patch = { attempt_count: trx.raw('attempt_count + 1') }
        eventData = { from, to, attempt: parcel.attemptCount + 1 }
        auditChanges = { status: { from, to }, attempt_count: parcel.attemptCount + 1 }
        break
      default:
        break
    }
    const returned = command.event === 'returned_to_origin'
    const restock = returned
      ? await checkRestock(trx, shopOrder.id, shipment.id, command.items ?? [], command.note)
      : []

    const cas = trx
      .from('shipments')
      .where({ id: shipment.id, shop_id: command.shopId, status: from })
    if (!returned) cas.whereNull('logistics_account_id')
    const changed = await cas
      .update({
        ...patch,
        status: to,
        version: trx.raw('version + 1'),
        updated_at: trx.raw('now()'),
      })
      .returning('id')
    if (changed.length !== 1) {
      throw refused(from, allowed, 'This parcel changed. Reload the order and try again.')
    }
    if (returned) {
      const cancelled = await trx
        .from('shop_orders')
        .where({ id: shopOrder.id, status: 'accepted' })
        .update({
          status: 'cancelled',
          cancel_reason: 'undeliverable',
          cancelled_at: trx.raw('now()'),
          version: trx.raw('version + 1'),
          updated_at: trx.raw('now()'),
        })
        .returning('id')
      if (cancelled.length !== 1) {
        throw refused(from, allowed, 'This order changed. Reload it and try again.')
      }
      // Every line's remaining units are cancelled, so the shop order's effective total is 0
      // (05 §3.6 "Parcel returned to origin").
      await trx
        .from('order_items')
        .where('shop_order_id', shopOrder.id)
        .update({
          cancelled_quantity: trx.raw('quantity - rejected_quantity - returned_quantity'),
          updated_at: trx.raw('now()'),
        })
      // The payment (05 §4.4 level 6), then the stock (level 7).
      const codMoved = cod ? await markCodNotCollected(trx, cod) : false
      await restockReturnedUnits(trx, {
        shopId: command.shopId,
        shipmentId: shipment.id,
        lines: restock.map((line) => ({ variantId: line.variantId, quantity: line.restock })),
        actorUserId: actor.userId,
        requestId: actor.requestId,
      })
      eventData = { from, to }
      auditChanges = {
        status: { from, to },
        restock: restock.map((line) => ({
          order_item_id: line.orderItemId,
          shipped: line.shipped,
          restocked: line.restock,
        })),
        ...(codMoved ? { cod: { from: 'awaiting_collection', to: 'not_collected' } } : {}),
      }
    } else {
      await trx
        .from('shop_orders')
        .where('id', shopOrder.id)
        .update({ version: trx.raw('version + 1'), updated_at: trx.raw('now()') })
    }

    const [stepRow]: { id: string }[] = await trx
      .table('shipment_events')
      .returning('id')
      .insert({
        shipment_id: shipment.id,
        shop_id: command.shopId,
        event: command.event,
        status: to,
        reason_code: command.event === 'delivery_failed' ? command.failureReason : null,
        actor_type: 'shop_member',
        actor_user_id: actor.userId,
        note: correction ? (command.note ?? CORRECTION_NOTE) : command.note,
        metadata: correction ? JSON.stringify({ tracking_corrected: true }) : null,
      })
    // The customer's email of the step (R1-S part 6d-iii): `shipment.updated` names this row,
    // and its template follows from it; `packed` has none, and the return's news is the
    // cancellation email below.
    if (command.event !== 'packed' && !returned) {
      await sendJob(trx, 'notifications.dispatch', {
        event: 'shipment.updated',
        shop_order_id: shopOrder.id,
        shipment_event_id: stepRow.id,
        request_id: actor.requestId,
        causation_id: null,
      })
    }
    // A COD parcel delivered with its cash not recorded: the shop is reminded in 24 hours
    // (05 §6.3 `delivered`, §8.9; R1-S part 6e-ii).
    if (to === 'delivered') {
      await remindCodOutcome(
        trx,
        shopOrder.id,
        {
          shopOrderStatus: shopOrder.status,
          shipmentStatus: to,
          codStatus: cod?.status ?? null,
          courierPath: false,
        },
        actor.requestId
      )
    }
    await trx.table('order_events').insert({
      order_id: order.id,
      shop_order_id: shopOrder.id,
      type: correction ? 'shipment.tracking_updated' : `shipment.${command.event}`,
      visibility: 'customer',
      data: JSON.stringify(eventData),
      actor_type: actor.type,
      actor_user_id: actor.userId,
    })
    await recordAudit(trx, {
      actorType: actor.type,
      actorUserId: actor.userId,
      actorRole: actor.role,
      requestId: actor.requestId,
      ipHash: actor.ipHash ?? null,
      action: correction ? 'shipment.update_tracking' : AUDIT_ACTION[command.event],
      subjectType: 'shipment',
      subjectId: shipment.id,
      shopId: command.shopId,
      changes: { ...auditChanges, shop_order_number: shopOrder.number },
    })
    if (returned) {
      await trx.table('order_events').insert({
        order_id: order.id,
        shop_order_id: shopOrder.id,
        type: 'shop_order.cancelled',
        visibility: 'customer',
        data: JSON.stringify({ from: 'accepted', to: 'cancelled', cancel_reason: 'undeliverable' }),
        actor_type: actor.type,
        actor_user_id: actor.userId,
      })
      await recomputeOrderStatus(trx, order, actor)
      await sendJob(trx, 'notifications.dispatch', {
        event: 'shop_order.cancelled',
        shop_order_id: shopOrder.id,
        request_id: actor.requestId,
        causation_id: null,
      })
      await recordAudit(trx, {
        actorType: actor.type,
        actorUserId: actor.userId,
        actorRole: actor.role,
        requestId: actor.requestId,
        ipHash: actor.ipHash ?? null,
        action: 'shop_order.cancel',
        subjectType: 'shop_order',
        subjectId: shopOrder.id,
        shopId: command.shopId,
        changes: {
          status: { from: 'accepted', to: 'cancelled' },
          cancel_reason: 'undeliverable',
        },
      })
    }
    return finish()
  })
}

type RestockPlan = {
  orderItemId: string
  variantId: string
  shipped: number
  restock: number
}

function invalid(errors: { field: string; code: string; message: string }[]) {
  return new DomainError('VALIDATION_FAILED', { detail: 'Some fields need attention.', errors })
}

/*
 * The restock decision of `returned_to_origin` against the parcel (05 §5.8; 06 §13.5):
 * the lines the parcel carried are its `shipment_items`. A named line that is not a line
 * of this shop order at all (another shop's, or none) is 404 `NOT_FOUND` (T-SEC-001 case
 * (c)); then, as 422 `VALIDATION_FAILED` with every problem: a line named twice, a line of
 * the order the parcel did not carry, a `restock_quantity` above the units it carried, a
 * carried line left out, and no `note` while any unit is not restocked.
 */
async function checkRestock(
  trx: TransactionClientContract,
  shopOrderId: string,
  shipmentId: string,
  items: { orderItemId: string; restockQuantity: number }[],
  note: string | null
): Promise<RestockPlan[]> {
  const ownLines: { id: string }[] = await trx
    .from('order_items')
    .where('shop_order_id', shopOrderId)
    .select('id')
  const own = new Set(ownLines.map((line) => line.id))
  if (items.some((item) => !own.has(item.orderItemId))) throw new DomainError('NOT_FOUND')

  const carried: { order_item_id: string; quantity: number; variant_id: string }[] = await trx
    .from('shipment_items as si')
    .join('order_items as oi', 'oi.id', 'si.order_item_id')
    .where('si.shipment_id', shipmentId)
    .orderBy('si.order_item_id', 'asc')
    .select('si.order_item_id', 'si.quantity', 'oi.variant_id')
  const byLine = new Map(carried.map((line) => [line.order_item_id, line]))
  const errors: { field: string; code: string; message: string }[] = []
  const seen = new Set<string>()
  items.forEach((item, index) => {
    const line = byLine.get(item.orderItemId)
    if (seen.has(item.orderItemId)) {
      errors.push({
        field: `items.${index}.order_item_id`,
        code: 'duplicate',
        message: 'This line is named twice.',
      })
    } else if (!line) {
      errors.push({
        field: `items.${index}.order_item_id`,
        code: 'not_shipped',
        message: 'This line was not in the parcel.',
      })
    } else if (item.restockQuantity > Number(line.quantity)) {
      errors.push({
        field: `items.${index}.restock_quantity`,
        code: 'max',
        message: `At most ${Number(line.quantity)} units of this line were in the parcel.`,
      })
    }
    seen.add(item.orderItemId)
  })
  if (carried.some((line) => !seen.has(line.order_item_id))) {
    errors.push({
      field: 'items',
      code: 'missing_line',
      message: 'Say how many units of every line in the parcel can be sold again.',
    })
  }
  const plan = carried.map((line) => ({
    orderItemId: line.order_item_id,
    variantId: line.variant_id,
    shipped: Number(line.quantity),
    restock: items.find((item) => item.orderItemId === line.order_item_id)?.restockQuantity ?? 0,
  }))
  if (errors.length === 0 && plan.some((line) => line.restock < line.shipped) && note === null) {
    errors.push({
      field: 'note',
      code: 'required',
      message: 'Say why the units that are not restocked cannot be sold again.',
    })
  }
  if (errors.length > 0) throw invalid(errors)
  return plan
}

/*
 * The hand-over's stock (05 §5.6): `shipment_items` for every line with kept units (its
 * quantity less the rejected and cancelled units; a line rejected in full is skipped),
 * then those units' `committed` reservations consumed. A line that cannot be consumed
 * means the stock is not reserved as the order says, so nothing is shipped.
 */
async function consumeKeptUnits(
  trx: TransactionClientContract,
  shopId: string,
  shopOrderId: string,
  shipmentId: string,
  actor: Actor,
  from: string,
  // The events still allowed if nothing ships, for the 409.
  stayed: string[]
) {
  const lines = await trx
    .from('order_items')
    .where('shop_order_id', shopOrderId)
    .orderBy('id', 'asc')
    .select('id', 'quantity', 'rejected_quantity', 'cancelled_quantity')
  const kept = lines
    .map((line) => ({
      orderItemId: line.id as string,
      quantity:
        Number(line.quantity) - Number(line.rejected_quantity) - Number(line.cancelled_quantity),
    }))
    .filter((line) => line.quantity > 0)
  if (kept.length === 0) throw refused(from, stayed, 'No units of this order are left to ship.')
  await trx.table('shipment_items').insert(
    kept.map((line) => ({
      shipment_id: shipmentId,
      order_item_id: line.orderItemId,
      shop_order_id: shopOrderId,
      quantity: line.quantity,
    }))
  )
  const problems = await consumeForShipment(trx, {
    shopId,
    shipmentId,
    lines: kept,
    requestId: actor.requestId,
  })
  if (problems.length > 0) {
    throw refused(
      from,
      stayed,
      'The stock for this parcel is not reserved as the order says, so it cannot be shipped. Contact DripNepal.'
    )
  }
}
