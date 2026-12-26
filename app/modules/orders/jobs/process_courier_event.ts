import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { raiseAlert } from '#modules/platform/alerts'
import { settingIn } from '#modules/platform/settings'
import { canTransition } from '#modules/platform/state_machine'
import { jobTx } from '#modules/platform/tx'
import {
  consumeForShipment,
  type ConsumeProblem,
} from '#modules/inventory/actions/consume_for_shipment'
import {
  eventKeys,
  closeTriggers,
  hasHeldReading,
  openReadings,
  recordCourierEvents,
  setEventOutcome,
} from '#modules/logistics/actions/courier_events'
import {
  isReturnStage,
  mapCourierLabel,
  readParcelDetail,
  readParcelHistory,
  type CourierParcelDetail,
} from '#modules/logistics/actions/courier_calls'
import { tellCancellationDeclined } from '#modules/orders/actions/end_for_customer'
import { recordCourierStep, type CourierStep } from '#modules/orders/actions/record_courier_step'
import { remindCodOutcome } from '#modules/orders/actions/remind_cod_outcome'
import { COURIER_SHIPMENT, MAX_DELIVERY_ATTEMPTS } from '#modules/orders/domain/shipment_machine'
import type { ShipmentStatus } from '#modules/orders/domain/shipment_status'
import { sendJob, type JobPayloads } from '#modules/platform/jobs'
import type { ShipmentRow } from '#modules/orders/queries'

/*
 * `orders.process_courier_event` (docs/05 §6.3, docs/04a §9.14; M6). NCM does
 * not sign its callbacks, so a callback or a poll answer is only a trigger:
 * this job reads the parcel's whole status history, stores each reading once
 * (`source = 'history'`), and replays the new ones in the courier's time
 * order through the pure mapping, in one transaction. A stage the callbacks
 * missed is still applied in its place (T-FUL-108). The trigger row ends
 * `looked_up`.
 *
 * Each reading ends `applied`, `ignored` or `held`. A held reading (a status
 * the machine refuses, an unknown label, a terminal shop order, a COD already
 * collected) raises an admin alert and stops the replay for that shipment
 * until staff resolve it.
 *
 * Before a courier `delivered` is applied, the parcel's detail is read
 * outside the transaction: NCM ends a returned parcel as `Delivered` too, so
 * a detail that reports a return to the vendor, or a history with a return
 * stage, makes the reading the end of a return instead (`returning` and a
 * vendor notice to record `returned_to_origin`). When the detail cannot be
 * read the reading stays open and the job retries; after its retries the
 * reading is `failed` (`return_check_failed`) with one alert, and the sweeper
 * sends the job again until the detail can be read. It is not held: closing a
 * held reading moves no parcel, so the delivery would never be recorded. Each of
 * those later runs reads the history and the detail once, and alerts no more.
 *
 * A pickup consumes the reserved stock (docs/05 §5.6) and clears an open
 * cancellation request with an alert: the parcel has left. Customer and
 * vendor notices are logged until the M1 notification handler exists.
 */

type JobInfo = { retryCount: number; retryLimit: number; requestId: string | null }

class StockConsumptionFailed extends Error {
  constructor(
    readonly problems: ConsumeProblem[],
    // The pickup reading it happened on: its outcome is written after the rollback.
    readonly reading: Reading
  ) {
    super('the pickup could not consume the reserved stock')
    this.name = 'StockConsumptionFailed'
  }
}

type Reading = {
  id: string
  event_key: string
  raw_status: string
  occurred_at: Date | null
  error: string | null
}

const RETURN_CHECK_FAILED = 'return_check_failed'
const STOCK_FAILED = 'stock: '

export async function processCourierEventJob(
  payload: JobPayloads['orders.process_courier_event'],
  job: JobInfo
) {
  const lastTry = job.retryCount >= job.retryLimit
  const loaded = await db
    .from('shipments as s')
    .join('logistics_accounts as la', 'la.id', 's.logistics_account_id')
    .where({ 's.id': payload.shipment_id, 's.shop_id': payload.shop_id })
    .select(
      's.id',
      's.shop_id',
      's.status',
      's.external_shipment_id',
      's.logistics_account_id',
      'la.provider_code'
    )
    .first()
  if (!loaded || !loaded.external_shipment_id) {
    if (payload.courier_event_id) {
      await jobTx((trx) => setEventOutcome(trx, payload.courier_event_id!, { status: 'ignored' }))
    }
    return 'not_booked'
  }

  // A held reading stops the replay until staff resolve it, and their resolution sends this
  // job again: reading the history now would only spend the courier's daily quota. The
  // shipment's triggers stay open, so after the hold the sweeper keeps sending the job until
  // a history read succeeds (the sweeper skips a shipment while it is held).
  if (await jobTx((trx) => hasHeldReading(trx, loaded.id))) return 'held_earlier'

  // Only the triggers that arrived before this read are answered by it.
  const readFrom = await db.rawQuery('SELECT clock_timestamp() AS at')
  const cutoff = readFrom.rows[0].at as Date
  const history = await readParcelHistory(loaded.logistics_account_id, loaded.external_shipment_id)
  if (!history.ok) {
    if (lastTry && payload.courier_event_id) {
      await jobTx((trx) =>
        setEventOutcome(trx, payload.courier_event_id!, {
          status: 'failed',
          error: history.error.code,
        })
      )
    }
    throw new Error(`courier history unavailable: ${history.error.code}`)
  }

  await jobTx(async (trx) => {
    await recordCourierEvents(
      trx,
      history.value.map((reading) => ({
        accountId: loaded.logistics_account_id,
        source: 'history' as const,
        eventKey: eventKeys.history(
          loaded.external_shipment_id,
          reading.rawStatus,
          reading.occurredAt
        ),
        externalShipmentId: loaded.external_shipment_id,
        shipmentId: loaded.id,
        shopId: loaded.shop_id,
        rawEvent: null,
        rawStatus: reading.rawStatus,
        occurredAt: reading.occurredAt,
        payload: {
          status: reading.rawStatus.slice(0, 256),
          ...(reading.occurredAt ? { timestamp: reading.occurredAt.toISOString() } : {}),
        },
        rawBodySha256: null,
        requestId: job.requestId,
      }))
    )
    // The history answers every open trigger of the shipment that arrived before the read.
    await closeTriggers(trx, loaded.id, cutoff)
  })

  // A delivery is checked against the parcel's detail, which is read outside the transaction.
  let detail: CourierParcelDetail | 'unavailable' | null = null
  if (await replayReachesDelivered(loaded.id, loaded.provider_code)) {
    const read = await readParcelDetail(loaded.logistics_account_id, loaded.external_shipment_id)
    detail = read.ok ? read.value : 'unavailable'
  }

  let outcome: string
  try {
    outcome = await jobTx((trx) =>
      replay(trx, loaded.id, loaded.provider_code, detail, lastTry, job.requestId)
    )
  } catch (error) {
    if (!(error instanceof StockConsumptionFailed)) throw error
    outcome = await jobTx(async (trx) => {
      await setEventOutcome(trx, error.reading.id, {
        status: 'failed',
        error: `${STOCK_FAILED}${error.problems.map((p) => p.reason).join(',')}`,
      })
      // Once for a pickup: the sweeper tries it again every 15 minutes until the stock is right.
      if (!error.reading.error?.startsWith(STOCK_FAILED)) {
        raiseAlert(
          'courier.pickup_stock_failed',
          {
            shipment_id: loaded.id,
            problems: error.problems.length,
          },
          trx
        )
      }
      return 'stock_failed'
    })
  }
  if (outcome === 'detail_unavailable')
    throw new Error('courier parcel detail unavailable; retrying')
  return outcome
}

// A dry run of the mapping over the open readings, without locks: does it reach `delivered`?
async function replayReachesDelivered(shipmentId: string, providerCode: string) {
  const shipment = await db.from('shipments').where('id', shipmentId).select('status').first()
  const readings = await db
    .from('courier_events')
    .where({ shipment_id: shipmentId, source: 'history' })
    .whereIn('processing_status', ['pending', 'failed'])
    .orderByRaw('occurred_at ASC NULLS FIRST, received_at ASC, id ASC')
    .select('raw_status')
  let status = shipment?.status as string
  for (const reading of readings) {
    const mapping = mapCourierLabel(providerCode, reading.raw_status, status)
    if (mapping.kind !== 'transition') continue
    for (const next of mapping.statuses) {
      if (next === 'delivered') return true
      if (canTransition(COURIER_SHIPMENT, status as ShipmentStatus, next as ShipmentStatus))
        status = next
    }
  }
  return false
}

const TERMINAL_SHOP_ORDER = new Set(['cancelled', 'rejected', 'completed'])

async function replay(
  trx: TransactionClientContract,
  shipmentId: string,
  providerCode: string,
  detail: CourierParcelDetail | 'unavailable' | null,
  lastTry: boolean,
  requestId: string | null
) {
  const head = await trx.from('shipments').where('id', shipmentId).select('shop_order_id').first()
  const shopOrderRow = await trx
    .from('shop_orders')
    .where('id', head.shop_order_id)
    .select('order_id')
    .first()
  await trx.from('orders').where('id', shopOrderRow.order_id).forUpdate().select('id').first()
  const shopOrder = await trx
    .from('shop_orders')
    .where('id', head.shop_order_id)
    .forUpdate()
    .first()
  let current = await trx.from('shipments').where('id', shipmentId).forUpdate().first()
  if (await hasHeldReading(trx, shipmentId)) return 'held_earlier'
  const cod = await trx
    .from('payments')
    .where({ shop_order_id: shopOrder.id, method: 'cod' })
    .select('status')
    .first()
  const codCollected = cod?.status === 'collected'

  // The customer is emailed of the last step this run applies, not of each one: a reading that
  // maps to `delivery_failed` then `returning`, or a catch-up of pickup and delivery, would
  // otherwise send two emails at once, the first already out of date (AC-FR-NOT-002-3; R1-S
  // part 6d-iii). Sent before every return, since whatever was applied commits.
  const steps: string[] = []
  // The courier says that the parcel is back at the shop (05 §6.3's mapping table).
  let cameBack = false
  const flush = async () => {
    // The shop is asked to confirm it only where it can: a courier may say so while the parcel is not
    // `returning` here yet, and its last label, which makes it so, says it again.
    if (cameBack && current.status === 'returning') {
      cameBack = false
      await sendJob(trx, 'notifications.dispatch', {
        event: 'shop_order.parcel_returned',
        shop_order_id: head.shop_order_id,
        shipment_id: shipmentId,
        request_id: requestId,
        causation_id: null,
      })
    }
    const last = steps.at(-1)
    steps.length = 0
    if (last === undefined) return
    await sendJob(trx, 'notifications.dispatch', {
      event: 'shipment.updated',
      shop_order_id: head.shop_order_id,
      shipment_event_id: last,
      request_id: requestId,
      causation_id: null,
    })
  }

  const hold = async (reading: Reading, reason: string) => {
    await flush()
    await setEventOutcome(trx, reading.id, { status: 'held', holdReason: reason })
    raiseAlert(
      'courier.reading_held',
      {
        shipment_id: shipmentId,
        courier_event_id: reading.id,
        reason,
      },
      trx
    )
    return 'held'
  }

  const readings = (await openReadings(trx, shipmentId)) as Reading[]
  for (const reading of readings) {
    if (TERMINAL_SHOP_ORDER.has(shopOrder.status)) return hold(reading, 'terminal_shop_order')
    if (current.status === 'cancelled') return hold(reading, 'not_allowed')
    const mapping = mapCourierLabel(providerCode, reading.raw_status, current.status)
    if (mapping.kind === 'unmapped') return hold(reading, 'unmapped_status')
    if (mapping.kind === 'none') {
      await setEventOutcome(trx, reading.id, { status: 'ignored' })
      if (mapping.notice === 'record_returned_to_origin') cameBack = true
      if (mapping.notice === 'courier_refund') {
        raiseAlert('courier.refund_initiated', { shipment_id: shipmentId }, trx)
      }
      continue
    }
    let statuses = [...mapping.statuses]
    // A reading that restates the current status (NCM sends `Sent for Delivery` again on a
    // second day) applies nothing; it is not a transition the machine refuses (2026-11-21).
    // Checked before the return check, so a repeated `Delivered` needs no detail read.
    if (statuses.length === 1 && statuses[0] === current.status) {
      await setEventOutcome(trx, reading.id, { status: 'ignored' })
      continue
    }
    if (statuses.includes('delivered')) {
      if (detail === null || detail === 'unavailable') {
        await flush()
        const alerted = reading.error === RETURN_CHECK_FAILED
        if (!lastTry && !alerted) return 'detail_unavailable'
        await setEventOutcome(trx, reading.id, { status: 'failed', error: RETURN_CHECK_FAILED })
        if (!alerted) {
          raiseAlert(
            'courier.return_check_failed',
            { shipment_id: shipmentId, courier_event_id: reading.id },
            trx
          )
        }
        return RETURN_CHECK_FAILED
      }
      const returned =
        detail.returnedToVendor === true ||
        (await historyHasReturnStage(trx, shipmentId, providerCode))
      if (returned) {
        cameBack = true
        statuses =
          current.status === 'returning'
            ? []
            : current.status === 'delivery_failed'
              ? ['returning']
              : ['delivery_failed', 'returning']
      }
    }
    if (statuses.length === 0) {
      await setEventOutcome(trx, reading.id, { status: 'ignored' })
      continue
    }
    for (const [index, next] of statuses.entries()) {
      const to = next as ShipmentStatus
      if (!canTransition(COURIER_SHIPMENT, current.status, to)) return hold(reading, 'not_allowed')
      if (
        to === 'out_for_delivery' &&
        current.status === 'delivery_failed' &&
        current.attempt_count >= MAX_DELIVERY_ATTEMPTS
      ) {
        return hold(reading, 'not_allowed')
      }
      if (codCollected && (to === 'delivery_failed' || to === 'returning'))
        return hold(reading, 'cod_collected')
      const key = statuses.length > 1 ? `${reading.event_key}#${index + 1}` : reading.event_key
      current = await applyStatus(trx, current, to, reading, key, requestId, steps)
      // The shop is owed the cash we told the courier to collect. The parcel is delivered all the
      // same; a person compares the two before the shop records the cash (05 §6.3, T-FUL-108).
      if (to === 'delivered' && detail !== null && detail !== 'unavailable') {
        const told = Number(current.cod_amount_minor)
        if (detail.codAmountMinor !== null && detail.codAmountMinor !== told) {
          raiseAlert(
            'courier.cod_amount_differs',
            { shipment_id: shipmentId, told_minor: told, courier_minor: detail.codAmountMinor },
            trx
          )
        }
      }
      // As the shop's own `delivered` (05 §6.3): with the cash not recorded, the shop is
      // reminded in 24 hours (R1-S part 6e-ii).
      if (to === 'delivered') {
        await remindCodOutcome(
          trx,
          shopOrder.id,
          {
            shopOrderStatus: shopOrder.status,
            shipmentStatus: to,
            codStatus: cod?.status ?? null,
            courierPath: true,
          },
          requestId
        )
      }
    }
    await setEventOutcome(trx, reading.id, {
      status: 'applied',
      mappedStatus: statuses[statuses.length - 1],
    })
  }
  await flush()
  return 'replayed'
}

async function historyHasReturnStage(
  trx: TransactionClientContract,
  shipmentId: string,
  providerCode: string
) {
  const labels = await trx
    .from('courier_events')
    .where('shipment_id', shipmentId)
    .select('raw_status')
  return labels.some((row) => isReturnStage(providerCode, row.raw_status))
}

// The courier steps the customer is emailed of; `out_for_delivery` and `in_transit` are not.
const CUSTOMER_STEPS: ReadonlySet<ShipmentStatus> = new Set([
  'shipped',
  'delivered',
  'delivery_failed',
  'returning',
])

// The members of the step's timeline row beside `from` and `to` (04a §11.4), as the shop's own steps.
function stepData(to: ShipmentStatus, parcel: ShipmentRow) {
  if (to === 'shipped') {
    return {
      courier_name: parcel.courier_name,
      tracking_number: parcel.tracking_number,
      tracking_url: parcel.tracking_url,
    }
  }
  // The courier gives no reason, so it is `other`, as on the `shipment_events` row.
  if (to === 'delivery_failed') return { reason: 'other', attempt: Number(parcel.attempt_count) }
  if (to === 'out_for_delivery') return { attempt: Number(parcel.attempt_count) }
  return {}
}

async function applyStatus(
  trx: TransactionClientContract,
  current: ShipmentRow,
  to: ShipmentStatus,
  reading: Reading,
  key: string,
  requestId: string | null,
  // The customer steps' new rows, for the run's one email (`flush` in `replay`).
  steps: string[]
) {
  const occurred = reading.occurred_at ? new Date(reading.occurred_at) : new Date()
  const patch: Record<string, unknown> = {}
  if (to === 'shipped') {
    const lines = await trx
      .from('shipment_items')
      .where('shipment_id', current.id)
      .select('order_item_id', 'quantity')
    const problems = await consumeForShipment(trx, {
      shopId: current.shop_id,
      shipmentId: current.id,
      lines: lines.map((line) => ({
        orderItemId: line.order_item_id,
        quantity: Number(line.quantity),
      })),
      requestId,
    })
    if (problems.length > 0) throw new StockConsumptionFailed(problems, reading)
    patch.shipped_at = occurred
    patch.attempt_count = 1
    if (current.cancel_requested_by === 'shop_order') {
      // The customer asked to cancel: they are told it is on its way (05 §6.3).
      const owner = await trx
        .from('shop_orders')
        .where('id', current.shop_order_id)
        .select('order_id')
        .firstOrFail()
      await tellCancellationDeclined(trx, {
        orderId: owner.order_id,
        shopOrderId: current.shop_order_id,
        actor: { type: 'system', userId: null, role: null, requestId },
      })
    }
    if (current.cancel_requested_at) {
      patch.cancel_requested_at = null
      patch.cancel_requested_by = null
      raiseAlert(
        'courier.pickup_after_cancel_request',
        {
          shipment_id: current.id,
          requested_by: current.cancel_requested_by,
        },
        trx
      )
    }
  } else if (to === 'out_for_delivery' && current.status === 'delivery_failed') {
    patch.attempt_count = current.attempt_count + 1
  } else if (to === 'delivered') {
    const days = Number(await settingIn(trx, 'return_window_days', 7))
    const shippedAt = current.shipped_at ? new Date(current.shipped_at) : occurred
    const deliveredAt = occurred < shippedAt ? shippedAt : occurred
    patch.delivered_at = deliveredAt
    patch.return_window_ends_at = new Date(deliveredAt.getTime() + days * 86_400_000)
  }
  const [updated] = await trx
    .from('shipments')
    .where({ id: current.id, status: current.status })
    .update({ ...patch, status: to, version: trx.raw('version + 1'), updated_at: trx.raw('now()') })
    .returning('*')
  const inserted = await trx.rawQuery(
    `INSERT INTO shipment_events (shipment_id, shop_id, event, status, reason_code, actor_type, raw_status,
       provider_event_key, occurred_at)
     VALUES (?, ?, ?, ?, CASE WHEN ? = 'delivery_failed' THEN 'other' END, 'provider', ?, ?, ?)
     ON CONFLICT (shipment_id, provider_event_key) WHERE provider_event_key IS NOT NULL DO NOTHING
     RETURNING id`,
    [
      current.id,
      current.shop_id,
      to === 'shipped' ? 'picked_up' : to,
      to,
      to,
      reading.raw_status.slice(0, 100),
      key,
      occurred,
    ]
  )
  // A step the customer is emailed of, as for the shop's own (05 §6.3 courier rows: "as the
  // manual"; R1-S part 6d-iii), counted once with the row it is about: a repeated update adds
  // no row. The run sends one email, for its last step.
  const row = inserted.rows[0] as { id: string } | undefined
  if (row) {
    if (CUSTOMER_STEPS.has(to)) steps.push(row.id)
    await recordCourierStep(trx, {
      shopOrderId: current.shop_order_id,
      event: to as CourierStep,
      data: { from: current.status, to, ...stepData(to, updated) },
      actor: 'provider',
    })
  }
  return updated
}
