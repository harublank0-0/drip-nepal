import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { DomainError, InvalidStateTransition } from '#exceptions/domain_error'
import { recordAudit } from '#modules/audit/actions/record_audit'
import {
  assignedPickupBranches,
  courierCapabilitiesOf,
  courierServices,
} from '#modules/logistics/actions/courier_calls'
import { closeHeldEvent, courierEvent } from '#modules/logistics/actions/courier_events'
import {
  accountsUsableByShop,
  activeBranches,
  isShopOwnAccount,
  logisticsSettings,
} from '#modules/logistics/queries'
import type { Actor } from '#modules/platform/actor'
import type { OwnShopCheck } from '#modules/platform/own_shop'
import { raiseAlert } from '#modules/platform/alerts'
import { idempotentTx, type IdempotencyScope } from '#modules/platform/idempotency'
import { sendJob } from '#modules/platform/jobs'
import { withTx } from '#modules/platform/tx'
import { lockShipmentChain } from '#modules/orders/actions/book_courier_shipment'
import { recordCourierStep } from '#modules/orders/actions/record_courier_step'
import {
  endShopOrderForCustomer,
  tellCancellationDeclined,
} from '#modules/orders/actions/end_for_customer'
import {
  liveShipmentOf,
  sellerShopOrder,
  shipmentById,
  type ShipmentRow,
  type ShipmentView,
} from '#modules/orders/queries'
import type { CustomerCancelReason } from '#shared/constants/orders'

/*
 * The courier booking operations around `bookCourierShipment` (docs/06 §13.8,
 * docs/05 §6.3; M6): the vendor's cancellation, the booking form's options,
 * and the staff operations on bookings and held readings. NCM has no
 * cancellation API, so a cancellation of a `booked` parcel is a request: the
 * job writes "cancel" on the parcel for NCM's staff, and what they did is
 * recorded by the shop for a parcel on its own account, or by DripNepal's staff
 * (05 §6.3 "Without `cancellation`"). The cancellations a shop order's own cancellation asks
 * for (`adminCancelShopOrder`, `orders.handle_shop_suspension`) come with
 * those operations (M7 and the suspension work).
 */

type LockedChain = Awaited<ReturnType<typeof lockShipmentChain>>

const audit = (actor: Actor) => ({
  actorType: actor.type,
  actorUserId: actor.userId,
  actorRole: actor.role,
  requestId: actor.requestId,
  ipHash: actor.ipHash ?? null,
})

function conflict(current: string, detail: string, allowed: string[] = []) {
  return new DomainError('INVALID_STATE_TRANSITION', {
    detail,
    extensions: { current_status: current, allowed_events: allowed },
  })
}

async function shipmentEvent(
  trx: TransactionClientContract,
  shipment: Pick<ShipmentRow, 'id' | 'shop_id'>,
  status: string,
  actor: Actor
) {
  await trx.table('shipment_events').insert({
    shipment_id: shipment.id,
    shop_id: shipment.shop_id,
    event: status,
    status,
    actor_type:
      actor.type === 'shop_member'
        ? 'shop_member'
        : actor.type === 'platform_staff'
          ? 'platform_staff'
          : 'system',
    actor_user_id: actor.type === 'system' ? null : actor.userId,
  })
}

// The reason the customer gave when they asked about a booked parcel. Without their request,
// the shop order's cancellation is another's (M7's adminCancelShopOrder), not built yet.
async function customerReason(trx: TransactionClientContract, shopOrderId: string) {
  const event = await trx
    .from('order_events')
    .where({ shop_order_id: shopOrderId, type: 'shop_order.cancellation_requested' })
    .orderBy('id', 'desc')
    .first()
  if (!event) {
    throw conflict(
      'booked',
      'This cancellation also ends the shop order, which is not available yet.'
    )
  }
  return event.data.customer_reason as CustomerCancelReason
}

// `booking_failed` → `cancelled`, with a new `pending` shipment so the vendor can book again.
export async function cancelFailedBooking(
  trx: TransactionClientContract,
  shipment: ShipmentRow,
  actor: Actor
) {
  await trx
    .from('shipments')
    .where({ id: shipment.id, status: shipment.status })
    .update({
      status: 'cancelled',
      cancelled_at: trx.raw('now()'),
      cancel_requested_at: null,
      cancel_requested_by: null,
      version: trx.raw('version + 1'),
      updated_at: trx.raw('now()'),
    })
  await shipmentEvent(trx, shipment, 'cancelled', actor)
  // A new `pending` shipment only for a shop order that goes on (05 §6.3: "unless the shop
  // order is ending"); callers hold its lock.
  const shopOrder = await trx
    .from('shop_orders')
    .where('id', shipment.shop_order_id)
    .select('status')
    .first()
  if (shopOrder?.status !== 'accepted') return shipment.id
  const [fresh] = await trx
    .table('shipments')
    .insert({ shop_order_id: shipment.shop_order_id, shop_id: shipment.shop_id })
    .returning('id')
  return fresh.id as string
}

export async function cancelCourierBooking<T>(
  command: { shopId: string; shopOrderNumber: string; reason: string | null },
  context: {
    actor: Actor
    idempotency: IdempotencyScope | null
    present: (shipment: ShipmentView) => T
  }
) {
  return idempotentTx(context.idempotency, async (trx) => {
    const { shipment } = await lockShipmentChain(trx, command.shopOrderNumber, command.shopId)
    if (!shipment || !shipment.logistics_account_id) {
      throw conflict(shipment?.status ?? 'none', 'This parcel has no courier booking.')
    }
    let resultId = shipment.id as string
    if (shipment.status === 'booking_failed') {
      resultId = await cancelFailedBooking(trx, shipment, context.actor)
      await recordAudit(trx, {
        ...audit(context.actor),
        action: 'shipment.cancel',
        subjectType: 'shipment',
        subjectId: shipment.id,
        shopId: command.shopId,
        changes: { status: { from: 'booking_failed', to: 'cancelled' }, new_shipment_id: resultId },
        reason: command.reason,
      })
    } else if (shipment.status === 'booked') {
      if (shipment.cancel_requested_at)
        throw conflict('booked', 'A cancellation of this parcel is already requested.')
      const provider = await trx
        .from('logistics_accounts')
        .where('id', shipment.logistics_account_id)
        .select('provider_code')
        .first()
      if (courierCapabilitiesOf(provider.provider_code)?.cancellation) {
        // No R1 courier cancels by API; the job for one that does comes with that courier.
        throw conflict('booked', 'This courier cancels through its own job, not available yet.')
      }
      await trx
        .from('shipments')
        .where({ id: shipment.id, status: 'booked' })
        .update({
          cancel_requested_at: trx.raw('now()'),
          cancel_requested_by: 'vendor',
          version: trx.raw('version + 1'),
          updated_at: trx.raw('now()'),
        })
      // The courier's staff are asked by the job; staff still record the outcome (05 §6.3).
      await sendJob(trx, 'orders.request_courier_cancellation', {
        shipment_id: shipment.id,
        shop_id: command.shopId,
        request_id: context.actor.requestId,
        causation_id: null,
      })
      raiseAlert(
        'courier.cancellation_requested',
        {
          shipment_id: shipment.id,
          requested_by: 'vendor',
        },
        trx
      )
      await recordAudit(trx, {
        ...audit(context.actor),
        action: 'shipment.cancel_request',
        subjectType: 'shipment',
        subjectId: shipment.id,
        shopId: command.shopId,
        changes: { cancel_requested_by: 'vendor' },
        reason: command.reason,
      })
    } else {
      throw conflict(
        shipment.status,
        shipment.status === 'booking_requested' || shipment.status === 'needs_reconciliation'
          ? 'The booking’s outcome is not known yet. Try again once it is.'
          : 'This parcel can no longer be cancelled.'
      )
    }
    return { status: 200, body: context.present((await shipmentById(trx, resultId))!) }
  })
}

/*
 * The courier's answer to a cancellation asked of it (05 §6.3), under the
 * caller's locks: declined, the request is cleared and the parcel goes out;
 * cancelled, the shop's own request ends the booking and opens a new parcel,
 * and the customer's ends the shop order with it.
 */
async function applyCancellationAnswer(
  trx: TransactionClientContract,
  command: {
    order: LockedChain['order']
    shopOrder: LockedChain['shopOrder']
    shipment: NonNullable<LockedChain['shipment']>
    answer: 'cancelled' | 'cancel_declined'
    actor: Actor
  }
) {
  const { order, shopOrder, shipment, actor } = command
  const customers = shipment.cancel_requested_by === 'shop_order'
  if (command.answer === 'cancel_declined') {
    await trx
      .from('shipments')
      .where({ id: shipment.id, status: 'booked' })
      .update({
        cancel_requested_at: null,
        cancel_requested_by: null,
        version: trx.raw('version + 1'),
        updated_at: trx.raw('now()'),
      })
    if (customers) {
      await tellCancellationDeclined(trx, {
        orderId: order.id,
        shopOrderId: shopOrder.id,
        actor,
      })
    }
    const none: Record<string, string> = {}
    return { action: 'shipment.cancel_decline', resultId: shipment.id as string, changes: none }
  }
  if (customers) {
    // The shop order ends with its parcel: first, so no new parcel is opened.
    await endShopOrderForCustomer(trx, {
      order,
      shopOrder,
      actor,
      reason: await customerReason(trx, shopOrder.id),
    })
  }
  const resultId = await cancelFailedBooking(trx, shipment, actor)
  const changes: Record<string, string> = customers ? {} : { new_shipment_id: resultId }
  return { action: 'shipment.cancel', resultId, changes }
}

/*
 * `recordCourierCancellation` ⚷ (docs/06 §13.8; product owner, 2026-12-14): the
 * shop records what its courier did with a cancellation asked of it. Only for a
 * parcel booked on the shop's own account, whose courier answers to the shop;
 * a parcel on DripNepal's account is 403, and stays with staff
 * (`adminResolveCourierBooking`). The caller says whose request it was shown:
 * recording "cancelled" cannot be undone, and a customer's request made since
 * would end their order instead of only the booking.
 */
export async function recordCourierCancellation<T>(
  command: {
    shopId: string
    shopOrderNumber: string
    outcome: 'cancelled' | 'cancel_declined'
    requestedBy: 'vendor' | 'shop_order'
  },
  context: {
    actor: Actor
    idempotency: IdempotencyScope | null
    present: (shipment: ShipmentView) => T
  }
) {
  return idempotentTx(context.idempotency, async (trx) => {
    const { order, shopOrder, shipment } = await lockShipmentChain(
      trx,
      command.shopOrderNumber,
      command.shopId
    )
    if (shipment?.status !== 'booked' || !shipment.cancel_requested_at) {
      throw conflict(
        shipment?.status ?? 'none',
        'No cancellation of this parcel is waiting for an answer.'
      )
    }
    if (!(await isShopOwnAccount(shipment.logistics_account_id!, command.shopId, trx))) {
      throw new DomainError('FORBIDDEN', {
        detail: 'DripNepal records this for parcels booked on its courier account.',
      })
    }
    if (shipment.cancel_requested_by !== command.requestedBy) {
      throw conflict('booked', 'The cancellation request has changed. Check the order again.')
    }
    const applied = await applyCancellationAnswer(trx, {
      order,
      shopOrder,
      shipment,
      answer: command.outcome,
      actor: context.actor,
    })
    await recordAudit(trx, {
      ...audit(context.actor),
      action: applied.action,
      subjectType: 'shipment',
      subjectId: shipment.id,
      shopId: command.shopId,
      changes: { outcome: command.outcome, ...applied.changes },
    })
    return { status: 200, body: context.present((await shipmentById(trx, applied.resultId))!) }
  })
}

/*
 * Staff record what they learned from the courier (docs/06 §13.8
 * `adminResolveCourierBooking`), on a shop checked against OD-44
 * (`ownShop`) after the key's insert, so a replayed key checks no code.
 */
export async function resolveCourierBooking<T>(
  command: {
    shopOrderNumber: string
    outcome: 'booked' | 'booking_failed' | 'cancelled' | 'cancel_declined'
    externalShipmentId: string | null
    note: string
  },
  context: {
    actor: Actor
    ownShop: OwnShopCheck
    idempotency: IdempotencyScope | null
    present: (shipment: ShipmentView) => T
  }
) {
  return idempotentTx(context.idempotency, async (trx) => {
    const { order, shopOrder, shipment } = await lockShipmentChain(trx, command.shopOrderNumber)
    if (!shipment) throw conflict('none', 'This parcel has no courier booking.')
    const flags = await context.ownShop(trx, [shipment.shop_id])
    if (!shipment.logistics_account_id) {
      throw conflict(shipment.status, 'This parcel has no courier booking.')
    }
    let resultId = shipment.id as string
    let action = 'shipment.booking_resolve'
    const changes: Record<string, string | null> = { outcome: command.outcome }
    if (command.outcome === 'booked' || command.outcome === 'booking_failed') {
      if (shipment.status !== 'needs_reconciliation') {
        throw new InvalidStateTransition(
          shipment.status,
          shipment.status === 'booked' && shipment.cancel_requested_at ? ['cancelled'] : []
        )
      }
      if (command.outcome === 'booked') {
        if (!command.externalShipmentId) {
          throw new DomainError('VALIDATION_FAILED', {
            errors: [
              {
                field: 'external_shipment_id',
                code: 'required',
                message: 'Enter the courier’s parcel ID.',
              },
            ],
          })
        }
        const taken = await trx
          .from('shipments')
          .where({
            logistics_account_id: shipment.logistics_account_id,
            external_shipment_id: command.externalShipmentId,
          })
          .whereNot('id', shipment.id)
          .first()
        if (taken) {
          throw new DomainError('VALIDATION_FAILED', {
            errors: [
              {
                field: 'external_shipment_id',
                code: 'already_used',
                message: 'This parcel ID belongs to another shipment.',
              },
            ],
          })
        }
      }
      await trx
        .from('shipments')
        .where({ id: shipment.id, status: 'needs_reconciliation' })
        .update({
          status: command.outcome,
          ...(command.outcome === 'booked'
            ? {
                external_shipment_id: command.externalShipmentId,
                tracking_number: command.externalShipmentId!.slice(0, 64),
                booked_at: trx.raw('now()'),
              }
            : {}),
          version: trx.raw('version + 1'),
          updated_at: trx.raw('now()'),
        })
      await shipmentEvent(trx, shipment, command.outcome, context.actor)
      if (command.outcome === 'booked') {
        await recordCourierStep(trx, {
          shopOrderId: shopOrder.id,
          event: 'booked',
          data: { from: 'needs_reconciliation', to: 'booked' },
          actor: context.actor,
        })
      } else {
        // The shop's email, as when the courier refuses a booking (05 §6.3).
        await sendJob(trx, 'notifications.dispatch', {
          event: 'shop_order.booking_failed',
          shop_order_id: shopOrder.id,
          shipment_id: shipment.id,
          request_id: context.actor.requestId,
          causation_id: null,
        })
      }
      changes.external_shipment_id = command.externalShipmentId
    } else {
      if (shipment.status !== 'booked' || !shipment.cancel_requested_at) {
        throw new InvalidStateTransition(
          shipment.status,
          shipment.status === 'needs_reconciliation' ? ['booked', 'booking_failed'] : []
        )
      }
      const applied = await applyCancellationAnswer(trx, {
        order,
        shopOrder,
        shipment,
        answer: command.outcome,
        actor: context.actor,
      })
      action = applied.action
      resultId = applied.resultId
      Object.assign(changes, applied.changes)
    }
    await recordAudit(trx, {
      ...audit(context.actor),
      action,
      subjectType: 'shipment',
      subjectId: shipment.id,
      shopId: shipment.shop_id,
      changes: { ...changes, ...flags },
      reason: command.note,
    })
    return { status: 200, body: context.present((await shipmentById(trx, resultId))!) }
  })
}

// Staff read a parcel's history again now (`adminRefreshCourierStatus`).
export async function refreshCourierStatus(shopOrderNumber: string, actor: Actor) {
  await withTx(async (trx) => {
    const { shipment } = await lockShipmentChain(trx, shopOrderNumber)
    if (!shipment?.external_shipment_id) {
      throw conflict(shipment?.status ?? 'none', 'This parcel has no courier booking to read.')
    }
    await sendJob(trx, 'orders.process_courier_event', {
      shipment_id: shipment.id,
      shop_id: shipment.shop_id,
      courier_event_id: null,
      request_id: actor.requestId,
      causation_id: null,
    })
  })
}

/*
 * Staff close a held reading after acting on it; the replay continues
 * (`adminResolveCourierEvent`). The reading's shop (null for one that
 * matched no shipment of a platform-owned account) is checked against
 * OD-44 (`ownShop`) before the change.
 */
export async function resolveCourierEvent(
  command: { eventId: string; status: 'applied' | 'ignored'; note: string },
  context: { actor: Actor; ownShop: OwnShopCheck }
) {
  const { actor } = context
  const existing = await courierEvent(command.eventId)
  if (!existing) throw new DomainError('NOT_FOUND')
  await withTx(async (trx) => {
    const current = await trx
      .from('courier_events')
      .where('id', command.eventId)
      .select('shop_id')
      .first()
    const flags = await context.ownShop(trx, [current?.shop_id ?? null])
    const closed = await closeHeldEvent(trx, command.eventId, command.status)
    if (!closed) throw new InvalidStateTransition(existing.processing_status, [])
    await recordAudit(trx, {
      ...audit(actor),
      action: 'courier_event.resolve',
      subjectType: 'courier_event',
      subjectId: command.eventId,
      shopId: closed.shop_id,
      changes: { processing_status: { from: 'held', to: command.status }, ...flags },
      reason: command.note,
    })
    if (closed.shipment_id) {
      await sendJob(trx, 'orders.process_courier_event', {
        shipment_id: closed.shipment_id,
        shop_id: closed.shop_id,
        courier_event_id: null,
        request_id: actor.requestId,
        causation_id: null,
      })
    }
  })
  return courierEvent(command.eventId)
}

/*
 * `adminRecordOrderVerification` (OD-57, FR-ORD-009; docs/06 §13.8): staff
 * record the platform's customer check. The `orders` row is locked first
 * (docs/05 §4.4 level 3), so a dispatch action cannot race the change. Setting
 * `review_required` or `failed` on an order with a parcel already `booked`
 * raises an alert: staff cancel the booking or resolve the verification.
 * An order is the staff member's own when any of its shop orders belongs to
 * a shop they own or work in (OD-44, `ownShop`).
 */
export async function recordOrderVerification(
  command: {
    orderNumber: string
    status: 'verified' | 'review_required' | 'failed'
    method: 'phone_call' | 'manual'
    notes: string | null
  },
  context: { actor: Actor; ownShop: OwnShopCheck }
) {
  const { actor } = context
  return withTx(async (trx) => {
    const order = await trx.from('orders').where('number', command.orderNumber).forUpdate().first()
    if (!order) throw new DomainError('NOT_FOUND')
    const shops: { shop_id: string }[] = await trx
      .from('shop_orders')
      .where('order_id', order.id)
      .select('shop_id')
    const flags = await context.ownShop(
      trx,
      shops.map((row) => row.shop_id)
    )
    await trx
      .from('orders')
      .where('id', order.id)
      .update({
        verification_status: command.status,
        verification_method: command.method,
        verified_at: command.status === 'verified' ? trx.raw('now()') : null,
        verification_notes: command.notes,
        updated_at: trx.raw('now()'),
      })
    await recordAudit(trx, {
      ...audit(actor),
      action: 'order.verify',
      subjectType: 'order',
      subjectId: order.id,
      changes: {
        verification_status: { from: order.verification_status, to: command.status },
        verification_method: command.method,
        ...flags,
      },
    })
    if (command.status !== 'verified') {
      const booked = await trx
        .from('shipments as s')
        .join('shop_orders as so', 'so.id', 's.shop_order_id')
        .where('so.order_id', order.id)
        .where('s.status', 'booked')
        .select('s.id')
      for (const row of booked) {
        raiseAlert(
          'order.verification_after_booking',
          {
            order_id: order.id,
            shipment_id: row.id,
            status: command.status,
          },
          trx
        )
      }
    }
    return trx
      .from('orders')
      .where('id', order.id)
      .select(
        'id',
        'number',
        'status',
        'verification_status',
        'verification_method',
        'verified_at',
        'verification_notes'
      )
      .first()
  })
}

/*
 * What the booking form offers (`getCourierBookingOptions`): the active
 * accounts of the owner type the shop's mode names, its pickup addresses (read by the caller from
 * `shops`), the courier's services, the account's assigned origin branches
 * (read live and cached, null when the courier did not answer) and the
 * destination branches suggested from the delivery district, and every active branch of the
 * courier, since the district only suggests the destination (R1-S part 6c-ii).
 */
export async function courierBookingOptions(command: {
  shopId: string
  shopOrderNumber: string
  accountId: string | null
}) {
  const shopOrder = await sellerShopOrder(command.shopId, command.shopOrderNumber)
  if (!shopOrder) throw new DomainError('NOT_FOUND')
  const shipment = await liveShipmentOf(db, shopOrder.id)
  const settings = await logisticsSettings(command.shopId)
  const usable = await accountsUsableByShop(command.shopId)
  // The accounts of the owner type the mode names (OD-58): the shop's own, or, in the `platform`
  // mode, the platform-owned ones it is allowed on, none once it has an active account of its own.
  const ownAccountActive = usable.some(
    (account) => account.ownerType === 'shop' && account.status === 'active'
  )
  const ownerType = settings.fulfillmentMode === 'platform' ? 'platform' : 'shop'
  const accounts =
    ownerType === 'platform' && ownAccountActive
      ? []
      : usable.filter((account) => account.status === 'active' && account.ownerType === ownerType)
  const chosen =
    accounts.find((account) => account.id === command.accountId) ??
    accounts.find((account) => account.id === settings.defaultAccountId) ??
    accounts[0] ??
    null
  const order = await db
    .from('orders')
    .where('id', shopOrder.order_id)
    .select('shipping_district_code')
    .first()
  let origin: string[] | null = []
  let destinations: Awaited<ReturnType<typeof activeBranches>> = []
  let services: readonly string[] = []
  let branches: Awaited<ReturnType<typeof activeBranches>> = []
  // Whether the chosen account's courier books by branch, so both branches are required.
  const branchesRequired = chosen
    ? Boolean(courierCapabilitiesOf(chosen.providerCode)?.branches)
    : false
  if (chosen) {
    services = courierServices(chosen.providerCode)
    if (branchesRequired) {
      branches = await activeBranches(chosen.providerCode)
      origin = await assignedPickupBranches(chosen.id)
      destinations = branches.filter(
        (branch) => branch.districtCode === order?.shipping_district_code
      )
    }
  }
  const assigned = origin === null ? null : new Set(origin.map((name) => name.toLowerCase()))
  return {
    shipment,
    settings,
    accounts,
    accountId: chosen?.id ?? null,
    services,
    branchesRequired,
    assignedBranchesAvailable: origin !== null,
    originBranches: assigned
      ? branches.filter((branch) => assigned.has(branch.name.toLowerCase()))
      : [],
    destinationBranches: destinations,
    // Every active branch of the courier: the district only suggests the destination (04a
    // §9.12), and the booking takes any of them (R1-S part 6c-ii).
    allBranches: branches,
  }
}
