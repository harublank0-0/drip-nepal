import { DomainError } from '#exceptions/domain_error'
import { formatWorkspaceNPR } from '#shared/format/money'
import { recordAudit } from '#modules/audit/actions/record_audit'
import type { Actor } from '#modules/platform/actor'
import { idempotentTx, type IdempotencyScope } from '#modules/platform/idempotency'
import { sendJob } from '#modules/platform/jobs'
import { conflict, lockShipmentChain } from '#modules/orders/actions/book_courier_shipment'
import { remindCodOutcome } from '#modules/orders/actions/remind_cod_outcome'
import { markCodCollected, markCodNotCollected } from '#modules/payments/actions/record_cod_outcome'

/*
 * `recordCodCollection` (docs/06 §13.5; docs/05 §6.5, §6.3, §8.9; 01 FR-FUL-002, FR-PAY-001;
 * 02 J-13 AC-J13-04, AC-J13-07, AC-J13-13 to -15; R1-S part 6d-ii): the shop records what
 * happened to the cash of a COD shop order, in one request transaction behind its
 * idempotency key (⚷). Locks follow docs/05 §4.4 through `lockShipmentChain` (the parent
 * order, the shop order, its live shipment), then the COD payment and its allocation (6).
 * The shop order is looked up in the caller's shop among those that reached
 * `awaiting_acceptance`, so anything else is 404 (T-SEC-001).
 *
 * - `collected` with `amount_minor` equal to the payment's `amount_minor` (partial
 *   collection is not allowed [Assumption OD-07]; a different amount is 422 on
 *   `amount_minor`), while the shipment is `shipped`, `out_for_delivery` or `delivered`:
 *   `awaiting_collection → collected`, captured in full (`markCodCollected`). Once
 *   collected, the shipment can only move to `delivered` (05 §6.3).
 * - `not_collected` while the shipment is `returning`, `returned_to_origin` or `delivered`
 *   (a dispute), never while `delivery_failed`, since another attempt can still deliver:
 *   `awaiting_collection → not_collected`. It takes no amount.
 * - The same outcome again is a 200 that changes nothing (05 §6.5: "CAS no-op if already
 *   collected"; the return to origin may already have set `not_collected`). Any other
 *   payment state, a shop order that is not accepted (the return to origin cancels it, and
 *   its payment is then already `not_collected`), and a shop order paid another way are 409
 *   `INVALID_STATE_TRANSITION` with the payment's status.
 *
 * Each recorded outcome bumps the shop order's `version`, writes the order event
 * `payment.cod_collected` (the customer sees it, `{from, to, amount_minor}`) or
 * `payment.cod_not_collected` (the shop's own, `{from, to}`; 04a §11.4) and the audit row
 * `payment.cod_collect` or `payment.cod_not_collected`, with the shop's `note` as its
 * `reason`; the note is never shown to the customer. In R1-S nothing posts to the ledger
 * (05 §7.3). `collected` sends `notifications.dispatch` (`payment.cod_collected`) in the
 * transaction for the customer's receipt (R1-S part 6d-iii), and, while the parcel is
 * still on its way on the manual path, `orders.cod_outcome_reminder` for 24 hours later,
 * which reminds the shop to record the delivery (`remindCodOutcome`, R1-S part 6e-ii).
 * Waiting for a later part: the support case a `not_collected` on a delivered parcel
 * opens (support cases follow the launch), so until then that order simply does not
 * complete (6e's auto-complete needs `collected`).
 * The caller has checked `shop.orders.process` and the `orders_process` gate (07 §4.4).
 */
export type CodOutcome = 'collected' | 'not_collected'

export type CodCollectionCommand = {
  shopId: string
  shopOrderNumber: string
  outcome: CodOutcome
  amountMinor: number | null
  note: string | null
}

export type CodCollectionResult = {
  shopOrder: { number: string; status: string; version: number }
  payment: { method: string; status: string; amountMinor: number; capturedMinor: number }
  nextSteps: string[]
}

const SHIPMENTS_FOR: Record<CodOutcome, ReadonlySet<string>> = {
  collected: new Set(['shipped', 'out_for_delivery', 'delivered']),
  not_collected: new Set(['returning', 'returned_to_origin', 'delivered']),
}

const EVENT_TYPE: Record<CodOutcome, string> = {
  collected: 'payment.cod_collected',
  not_collected: 'payment.cod_not_collected',
}

const AUDIT_ACTION: Record<CodOutcome, string> = {
  collected: 'payment.cod_collect',
  not_collected: 'payment.cod_not_collected',
}

function shipmentRefusal(outcome: CodOutcome, shipment: string | null) {
  if (outcome === 'not_collected' && shipment === 'delivery_failed') {
    return 'The courier can still try again, so the cash may yet be collected. Send the parcel back to the shop first if it will not be delivered.'
  }
  return outcome === 'collected'
    ? 'Cash can be recorded as collected once the parcel has shipped.'
    : 'Cash can be recorded as not collected once the parcel is on its way back, or after a delivery.'
}

export async function recordCodCollection<T>(
  command: CodCollectionCommand,
  context: {
    actor: Actor
    idempotency: IdempotencyScope | null
    present: (result: CodCollectionResult) => T
  }
) {
  const { actor } = context
  return idempotentTx(context.idempotency, async (trx) => {
    const { order, shopOrder, shipment } = await lockShipmentChain(
      trx,
      command.shopOrderNumber,
      command.shopId
    )
    const cod = await trx
      .from('payments')
      .where({ shop_order_id: shopOrder.id, method: 'cod' })
      .forUpdate()
      .first()
    if (!cod) throw conflict(shopOrder.status, 'This order was not paid in cash on delivery.')

    const finish = async () => {
      const head = await trx
        .from('shop_orders')
        .where('id', shopOrder.id)
        .select('number', 'status', 'version')
        .first()
      const payment = await trx
        .from('payments')
        .where('id', cod.id)
        .select('method', 'status', 'amount_minor', 'captured_minor')
        .first()
      const stillMoving = shipment && ['shipped', 'out_for_delivery'].includes(shipment.status)
      return {
        status: 200,
        body: context.present({
          shopOrder: { number: head.number, status: head.status, version: Number(head.version) },
          payment: {
            method: payment.method,
            status: payment.status,
            amountMinor: Number(payment.amount_minor),
            capturedMinor: Number(payment.captured_minor),
          },
          nextSteps: payment.status === 'collected' && stillMoving ? ['mark_delivered'] : [],
        }),
      }
    }

    // The same outcome again changes nothing.
    if (cod.status === command.outcome) {
      if (command.outcome === 'collected' && command.amountMinor !== Number(cod.amount_minor)) {
        throw amountMismatch(Number(cod.amount_minor))
      }
      return finish()
    }
    if (shopOrder.status !== 'accepted') {
      throw conflict(
        cod.status,
        shopOrder.status === 'awaiting_acceptance'
          ? 'Accept the order and ship it before recording its cash.'
          : 'This order is closed, so its cash outcome cannot change.'
      )
    }
    if (cod.status !== 'awaiting_collection') {
      throw conflict(
        cod.status,
        cod.status === 'collected'
          ? 'Cash is already recorded as collected. Contact support if that was a mistake.'
          : 'Cash is already recorded as not collected. Contact support if it was collected after all.'
      )
    }
    const shipmentStatus = (shipment?.status as string | undefined) ?? null
    if (shipmentStatus === null || !SHIPMENTS_FOR[command.outcome].has(shipmentStatus)) {
      throw conflict(cod.status, shipmentRefusal(command.outcome, shipmentStatus))
    }
    if (command.outcome === 'collected') {
      if (command.amountMinor !== Number(cod.amount_minor)) {
        throw amountMismatch(Number(cod.amount_minor))
      }
      await markCodCollected(trx, { id: cod.id, shopOrderId: shopOrder.id })
      // The customer's receipt (01 AC-FR-NOT-002-1; R1-S part 6d-iii).
      await sendJob(trx, 'notifications.dispatch', {
        event: 'payment.cod_collected',
        shop_order_id: shopOrder.id,
        request_id: actor.requestId,
        causation_id: null,
      })
      // Cash recorded while the parcel is still on its way: the shop is reminded in 24 hours
      // to record the delivery (05 §6.5 `collected`, §8.9; R1-S part 6e-ii).
      await remindCodOutcome(
        trx,
        shopOrder.id,
        {
          shopOrderStatus: shopOrder.status,
          shipmentStatus,
          codStatus: 'collected',
          courierPath: shipment.logistics_account_id !== null,
        },
        actor.requestId
      )
    } else {
      await markCodNotCollected(trx, cod)
    }
    await trx
      .from('shop_orders')
      .where('id', shopOrder.id)
      .update({ version: trx.raw('version + 1'), updated_at: trx.raw('now()') })

    const to = command.outcome
    await trx.table('order_events').insert({
      order_id: order.id,
      shop_order_id: shopOrder.id,
      type: EVENT_TYPE[to],
      visibility: to === 'collected' ? 'customer' : 'shop',
      data: JSON.stringify(
        to === 'collected'
          ? { from: 'awaiting_collection', to, amount_minor: Number(cod.amount_minor) }
          : { from: 'awaiting_collection', to }
      ),
      actor_type: actor.type,
      actor_user_id: actor.userId,
    })
    await recordAudit(trx, {
      actorType: actor.type,
      actorUserId: actor.userId,
      actorRole: actor.role,
      requestId: actor.requestId,
      ipHash: actor.ipHash ?? null,
      action: AUDIT_ACTION[to],
      subjectType: 'payment',
      subjectId: cod.id,
      shopId: command.shopId,
      reason: command.note,
      changes: {
        status: { from: 'awaiting_collection', to },
        amount_minor: Number(cod.amount_minor),
        shipment_status: shipmentStatus,
        shop_order_number: shopOrder.number,
      },
    })
    return finish()
  })
}

function amountMismatch(due: number) {
  return new DomainError('VALIDATION_FAILED', {
    detail: 'Some fields need attention.',
    errors: [
      {
        field: 'amount_minor',
        code: 'amount_mismatch',
        message: `Record the whole amount due, ${formatWorkspaceNPR(due)}. A part payment is handled by DripNepal.`,
      },
    ],
  })
}
