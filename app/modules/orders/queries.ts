import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { UNFINISHED_COURIER_STATUSES } from '#modules/orders/domain/shipment_machine'

/*
 * Reads of the `orders` tables for the HTTP layer and the modules that pass
 * checks into `logistics` and `shops` (docs/09 §3.9). Seller reads take the
 * resolved shop ID and only see a shop order once `acceptance_due_at` is set
 * (docs/04a §11 "Access"): anything else is simply not found (T-SEC-001).
 */

export type ShipmentView = {
  id: string
  shopOrderId: string
  shopOrderNumber: string
  shopId: string
  status: string
  logisticsAccountId: string | null
  pickupAddressId: string | null
  merchantReference: string | null
  externalShipmentId: string | null
  serviceCode: string | null
  originBranchId: string | null
  destinationBranchId: string | null
  cancelRequestedAt: Date | null
  cancelRequestedBy: string | null
  codAmountMinor: number | null
  courierName: string | null
  trackingNumber: string | null
  trackingUrl: string | null
  bookedAt: Date | null
  shippedAt: Date | null
  deliveredAt: Date | null
  cancelledAt: Date | null
  returnWindowEndsAt: Date | null
  attemptCount: number
  version: number
  createdAt: Date
  updatedAt: Date
}

type Reader = TransactionClientContract | typeof db

// A `shipments` row as the query builder returns it (snake_case).
export type ShipmentRow = {
  id: string
  shop_order_id: string
  shop_id: string
  status: string
  logistics_account_id: string | null
  pickup_address_id: string | null
  merchant_reference: string | null
  external_shipment_id: string | null
  service_code: string | null
  origin_branch_id: string | null
  destination_branch_id: string | null
  cancel_requested_at: Date | null
  cancel_requested_by: string | null
  cod_amount_minor: string | number | null
  courier_name: string | null
  tracking_number: string | null
  tracking_url: string | null
  booked_at: Date | null
  shipped_at: Date | null
  delivered_at: Date | null
  cancelled_at: Date | null
  return_window_ends_at: Date | null
  attempt_count: number
  version: number
  created_at: Date
  updated_at: Date
  shop_order_number?: string
}

export async function shipmentById(
  reader: Reader,
  shipmentId: string
): Promise<ShipmentView | null> {
  const row = await reader
    .from('shipments as s')
    .join('shop_orders as so', 'so.id', 's.shop_order_id')
    .where('s.id', shipmentId)
    .select('s.*', 'so.number as shop_order_number')
    .first()
  return row ? toView(row) : null
}

export function toView(row: ShipmentRow): ShipmentView {
  return {
    id: row.id,
    shopOrderId: row.shop_order_id,
    shopOrderNumber: row.shop_order_number ?? '',
    shopId: row.shop_id,
    status: row.status,
    logisticsAccountId: row.logistics_account_id,
    pickupAddressId: row.pickup_address_id,
    merchantReference: row.merchant_reference,
    externalShipmentId: row.external_shipment_id,
    serviceCode: row.service_code,
    originBranchId: row.origin_branch_id,
    destinationBranchId: row.destination_branch_id,
    cancelRequestedAt: row.cancel_requested_at,
    cancelRequestedBy: row.cancel_requested_by,
    codAmountMinor: row.cod_amount_minor === null ? null : Number(row.cod_amount_minor),
    courierName: row.courier_name,
    trackingNumber: row.tracking_number,
    trackingUrl: row.tracking_url,
    bookedAt: row.booked_at,
    shippedAt: row.shipped_at,
    deliveredAt: row.delivered_at,
    cancelledAt: row.cancelled_at,
    returnWindowEndsAt: row.return_window_ends_at,
    attemptCount: row.attempt_count,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

// The shop order a seller may see, by its number inside the resolved shop.
export async function sellerShopOrder(shopId: string, number: string) {
  return db
    .from('shop_orders')
    .where({ shop_id: shopId, number })
    .whereNotNull('acceptance_due_at')
    .select('id', 'order_id', 'number', 'status', 'shop_id')
    .first()
}

// The live (not cancelled) shipment of a shop order; R1 has one (A-28).
export async function liveShipmentOf(reader: Reader, shopOrderId: string) {
  const row = await reader
    .from('shipments as s')
    .join('shop_orders as so', 'so.id', 's.shop_order_id')
    .where('s.shop_order_id', shopOrderId)
    .whereNot('s.status', 'cancelled')
    .select('s.*', 'so.number as shop_order_number')
    .first()
  return row ? toView(row) : null
}

// Passed into `logistics` (docs/04a §9.9): a parcel still needs the account.
export async function accountHasUnfinishedShipments(
  trx: TransactionClientContract,
  accountId: string
) {
  const row = await trx
    .from('shipments')
    .where('logistics_account_id', accountId)
    .whereIn('status', [...UNFINISHED_COURIER_STATUSES])
    .first()
  return Boolean(row)
}

// Passed into `shops` (docs/04a §6.6): a shipment references the pickup address.
export async function pickupAddressReferenced(trx: TransactionClientContract, addressId: string) {
  const row = await trx.from('shipments').where('pickup_address_id', addressId).first()
  return Boolean(row)
}

// The admin queue of docs/06 §13.8 `adminListCourierBookings`.
// adminListCourierBookings: the longest-waiting first (`updated_at`, `id`; docs/06 §6.2).
export async function courierBookingQueue(filters: {
  queue: 'needs_reconciliation' | 'cancel_requested'
  limit: number
  seek: { key: string; id: string } | null
}) {
  const query = db
    .from('shipments as s')
    .join('shop_orders as so', 'so.id', 's.shop_order_id')
    .select('s.*', 'so.number as shop_order_number')
    .select(
      db.raw(
        `to_char(s.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as sort_key`
      )
    )
    .orderBy('s.updated_at', 'asc')
    .orderBy('s.id', 'asc')
    .limit(filters.limit + 1)
  if (filters.queue === 'needs_reconciliation') query.where('s.status', 'needs_reconciliation')
  else query.where('s.status', 'booked').whereNotNull('s.cancel_requested_at')
  if (filters.seek) {
    query.whereRaw('(s.updated_at, s.id) > (?::timestamptz, ?::uuid)', [
      filters.seek.key,
      filters.seek.id,
    ])
  }
  const rows = await query
  const last = rows.length > filters.limit ? rows[filters.limit - 1] : null
  return {
    shipments: rows.slice(0, filters.limit).map(toView),
    last: last ? { key: last.sort_key as string, id: last.id as string } : null,
  }
}

/*
 * The open cash-on-delivery orders that count against the COD limit
 * (`cod_max_open_orders_per_customer`, docs/00 A-60, 01 AC-FR-CHK-007-2;
 * docs/risks-and-open-decisions.md §2.3, 2026-11-29; R1-S part 4e). Both are
 * counts for `quoteCheckout`, which only compares them with the limit, and
 * for `placeOrder` (part 4f) to read again inside its transaction.
 *
 * - By account (`openCodOrdersOfAccount`, a signed-in user only): the user's
 *   `cod` orders that are `placed` or `in_progress`, through
 *   `orders_cod_open_idx`. An order counts until each of its shop orders is
 *   terminal.
 * - By phone (`openCodOrdersOfPhone`, guest and signed-in orders together):
 *   the `cod` orders with this `contact_phone_hash` that are `placed` or
 *   `in_progress`, through `orders_cod_open_phone_idx`, and that still have a
 *   shop order the customer is waiting on: one that is `awaiting_acceptance`
 *   or `accepted` and has no shipment that is `delivered` or
 *   `returned_to_origin`. So a repeat buyer is not blocked during the return
 *   window, and an order whose parcels have all been delivered, returned or
 *   cancelled stops counting.
 */
type CountOptions = { client?: Reader }

export async function openCodOrdersOfAccount(
  userId: string,
  options: CountOptions = {}
): Promise<number> {
  const client = options.client ?? db
  const row: { count: number } | null = await client
    .from('orders')
    .where('customer_user_id', userId)
    .where('payment_method', 'cod')
    .whereIn('status', ['placed', 'in_progress'])
    .select(db.raw('count(*)::int AS count'))
    .first()
  return row?.count ?? 0
}

export async function openCodOrdersOfPhone(
  phoneHash: Buffer,
  options: CountOptions = {}
): Promise<number> {
  const client = options.client ?? db
  const row: { count: number } | null = await client
    .from('orders as o')
    .where('o.contact_phone_hash', phoneHash)
    .where('o.payment_method', 'cod')
    .whereIn('o.status', ['placed', 'in_progress'])
    .whereExists((waiting) => {
      waiting
        .from('shop_orders as so')
        .whereColumn('so.order_id', 'o.id')
        .whereIn('so.status', ['awaiting_acceptance', 'accepted'])
        .whereNotExists((finished) => {
          finished
            .from('shipments as s')
            .whereColumn('s.shop_order_id', 'so.id')
            .whereIn('s.status', ['delivered', 'returned_to_origin'])
        })
    })
    .select(db.raw('count(*)::int AS count'))
    .first()
  return row?.count ?? 0
}
