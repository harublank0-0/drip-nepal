import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { InvariantViolation } from '#exceptions/programming_errors'
import type { LateCheck } from '#modules/orders/domain/late_delivery'
import {
  DELIVERY_STEPS,
  deliveryStatusesAt,
  PARCEL_STEPS,
  type DeliveryStep,
} from '#modules/orders/domain/parcel_step'
import type { ShipmentEvent } from '#modules/orders/domain/shipment_event'
import type { ShipmentStatus } from '#modules/orders/domain/shipment_status'
import type { ShopOrderStatus } from '#modules/orders/domain/shop_order_status'
import { shopOrderGoods, type LeadItem } from '#modules/orders/internal/line_photos'
import { orderSearchSql, type ShopOrderSearch } from '#modules/orders/internal/order_search'
import {
  RECIPIENT_MASK_SQL,
  recipientMaskSource,
  type RecipientMaskRow,
  type RecipientMaskSource,
} from '#modules/orders/internal/recipient_mask'
import {
  COUNTED_UP_TO,
  readListPage,
  type ListEnd,
  type ListSeek,
} from '#modules/platform/list_page'
import {
  inListOrder,
  sortedTime,
  tabCounts,
  type ListOrder,
  type TabCounts,
} from '#modules/platform/table_query'
import type { OrderEventActorType } from '#shared/orders/event_source'
import { FINISHED_STEPS } from '#shared/orders/parcel_step'

/*
 * The shop's delivery queue (`listShopParcels`, `/seller/{shopSlug}/delivery`; 06 §13.5, §6.3; 01
 * FR-SHOP-017; docs/12 §9, workspace part V4a): the live parcel of each shop order, the one that is
 * not `cancelled` (A-28), by the step it is at. Only shop orders that reached
 * `awaiting_acceptance` are read (07 §5.2 rule 0), and a step that is left to do counts for an
 * accepted order only, as the `parcel` filter of the orders list and the work list count it: a
 * parcel that was never sent for an order that ended is no parcel any more. The two ends of the
 * way, `delivered` and `returned`, hold it whatever became of the order after.
 *
 * Without a step the list holds every parcel that is left to do. It is sorted by the last news of
 * the parcel: the time of its last event, a corrected tracking number left out, or, where none was
 * written yet (the new parcel after a cancelled booking too), the time the order was accepted. That
 * time is worked out for each row, so the shop's parcels at the step are read and sorted in memory;
 * `shop_orders_seller_list_idx` finds its orders and `shipments_shop_order_key` their parcels. The
 * steps left to do read the accepted orders only; the two ends of the way read every order the shop
 * had, their counts too, so they cost more as a shop grows (06 §6.3).
 */
export const SHOP_PARCEL_SORTS = ['updated_asc', 'updated_desc'] as const
export type ShopParcelSort = (typeof SHOP_PARCEL_SORTS)[number]

export type ShopParcelFilters = {
  shopId: string
  search?: ShopOrderSearch
  step?: DeliveryStep
  sort: ShopParcelSort
  limit: number
  seek: ListSeek | null
}

export type ShopParcel = {
  number: string
  orderNumber: string
  orderStatus: ShopOrderStatus
  status: ShipmentStatus
  itemCount: number
  leadItem: LeadItem
  courierName: string | null
  trackingNumber: string | null
  trackingUrl: string | null
  // The shop, or the customer, asked for a booked parcel not to be sent; the courier has not answered.
  cancelRequestedAt: Date | null
  // Null while nothing was recorded; `updatedAt` is then the time the order was accepted.
  lastEvent: { event: ShipmentEvent; actorType: OrderEventActorType } | null
  updatedAt: Date
  // What the late flag of 05 §6.1 is worked out from (`deliverBy`, `isShopOrderLate`).
  lateCheck: LateCheck
  payment: { method: string; status: string; amountMinor: number }
  recipient: RecipientMaskSource
}

type Reader = TransactionClientContract | typeof db

const statusList = (statuses: readonly ShipmentStatus[]) =>
  statuses.map((status) => `'${status}'`).join(', ')

// Fixed text on the shop order `so` and its parcel `s`.
export const STEP_SQL = Object.fromEntries(
  DELIVERY_STEPS.map((step) => {
    const at = `s.status IN (${statusList(deliveryStatusesAt(step))})`
    return [
      step,
      step === 'delivered' || step === 'returned' ? at : `so.status = 'accepted' AND ${at}`,
    ]
  })
) as Record<DeliveryStep, string>

const TO_DO_SQL = `so.status = 'accepted' AND s.status IN (${statusList(PARCEL_STEPS.flatMap(deliveryStatusesAt))})`

export const LIVE_PARCEL_JOIN = `JOIN shipments AS s ON s.shop_order_id = so.id AND s.status <> 'cancelled'`

// A corrected tracking number is marked as one, whatever its note says (04a §11.6).
const LAST_EVENT_JOIN = `LEFT JOIN LATERAL (SELECT e.event, e.actor_type, e.occurred_at
  FROM shipment_events AS e
  WHERE e.shipment_id = s.id AND e.metadata->'tracking_corrected' IS NULL
  ORDER BY e.occurred_at DESC, e.id DESC LIMIT 1) AS le ON true
  CROSS JOIN LATERAL (SELECT coalesce(le.occurred_at, so.accepted_at, s.created_at) AS updated_at) AS news`

const UPDATED = sortedTime('news.updated_at', 'so.id')
const SORTED: Record<ShopParcelSort, ListOrder> = {
  updated_asc: { by: UPDATED, direction: 'asc' },
  updated_desc: { by: UPDATED, direction: 'desc' },
}

type ParcelFilters = Pick<ShopParcelFilters, 'shopId' | 'search'>

// What every tab shares: the shop, its live parcels and the search.
function parcelsOf(client: Reader, { shopId, search }: ParcelFilters) {
  const query = client
    .from('shop_orders as so')
    .joinRaw(LIVE_PARCEL_JOIN)
    .where('so.shop_id', shopId)
    .whereNotNull('so.acceptance_due_at')
  if (search) {
    const found = orderSearchSql(search)
    query.whereRaw(found.sql, found.bindings)
  }
  return query
}

type ParcelRow = {
  id: string
  number: string
  order_number: string
  order_status: ShopOrderStatus
  status: ShipmentStatus
  courier_name: string | null
  tracking_number: string | null
  tracking_url: string | null
  cancel_requested_at: Date | null
  event: ShipmentEvent | null
  actor_type: OrderEventActorType | null
  updated_at: Date
  placed_at: Date
  payment_method: string
  est_max_days_snapshot: number
  sort_key: string
} & RecipientMaskRow

async function parcelRows(
  client: Reader,
  filters: ShopParcelFilters,
  seek: ListSeek | null,
  limit: number
): Promise<ParcelRow[]> {
  const query = parcelsOf(client, filters)
    .join('orders as o', 'o.id', 'so.order_id')
    .joinRaw(LAST_EVENT_JOIN)
    .whereRaw(filters.step ? STEP_SQL[filters.step] : TO_DO_SQL)
    .select(
      'so.id',
      'so.number',
      'o.number as order_number',
      'so.status as order_status',
      's.status',
      's.courier_name',
      's.tracking_number',
      's.tracking_url',
      's.cancel_requested_at',
      'le.event',
      'le.actor_type',
      'news.updated_at',
      'o.placed_at',
      'o.payment_method',
      'so.est_max_days_snapshot'
    )
    .select(db.raw(RECIPIENT_MASK_SQL))
  return inListOrder(query, SORTED[filters.sort], seek, limit)
}

type PaymentRow = {
  shop_order_id: string
  method: string
  status: string
  amount_minor: string | number
}

export async function shopParcelList(
  filters: ShopParcelFilters,
  options: { client?: Reader } = {}
): Promise<{ items: ShopParcel[]; previous: ListEnd | null; next: ListEnd | null }> {
  const client = options.client ?? db
  const page = await readListPage(filters.limit, filters.seek, (seek, limit) =>
    parcelRows(client, filters, seek, limit)
  )
  const ids = page.rows.map((row) => row.id)
  const goods = await shopOrderGoods(client, ids)
  const payments: PaymentRow[] =
    ids.length === 0
      ? []
      : await client
          .from('payments')
          .whereIn('shop_order_id', ids)
          .where('method', 'cod')
          .select('shop_order_id', 'method', 'status', 'amount_minor')
  const paymentOf = new Map(payments.map((payment) => [payment.shop_order_id, payment]))
  return {
    items: page.rows.map((row) => {
      const payment = paymentOf.get(row.id)
      if (!payment) throw new InvariantViolation(`shop order ${row.number} has no payment`)
      const items = goods.get(row.id)
      if (!items) throw new InvariantViolation(`shop order ${row.number} has no line`)
      return {
        number: row.number,
        orderNumber: row.order_number,
        orderStatus: row.order_status,
        status: row.status,
        itemCount: items.itemCount,
        leadItem: items.leadItem,
        courierName: row.courier_name,
        trackingNumber: row.tracking_number,
        trackingUrl: row.tracking_url,
        cancelRequestedAt: row.cancel_requested_at,
        lastEvent:
          row.event === null || row.actor_type === null
            ? null
            : { event: row.event, actorType: row.actor_type },
        updatedAt: row.updated_at,
        lateCheck: {
          status: row.order_status,
          shipmentStatus: row.status,
          // A gateway order (R1.1) will read its capture, as `getShopOrder` does.
          enteredAwaitingAcceptanceAt: row.payment_method === 'cod' ? row.placed_at : null,
          estMaxDays: row.est_max_days_snapshot,
        },
        payment: {
          method: payment.method,
          status: payment.status,
          amountMinor: Number(payment.amount_minor),
        },
        recipient: recipientMaskSource(row),
      }
    }),
    previous: page.previous,
    next: page.next,
  }
}

/*
 * The numbers on the queue's tabs under the search: each step's own, and for `all` the parcels that
 * are left to do. One statement, so every tab counts the same moment, and each stops after `upTo`.
 */
export async function shopParcelCounts(
  filters: ParcelFilters,
  options: { client?: Reader; upTo?: number } = {}
): Promise<TabCounts<DeliveryStep>> {
  const client = options.client ?? db
  const upTo = options.upTo ?? COUNTED_UP_TO
  const countOf = (step: DeliveryStep) => {
    const capped = parcelsOf(client, filters)
      .whereRaw(STEP_SQL[step])
      .select(db.raw('1'))
      .limit(upTo + 1)
      .as('capped')
    return client.query().from(capped).count('*').as(step)
  }
  const row: Record<DeliveryStep, string> = await client
    .query()
    .select(...DELIVERY_STEPS.map(countOf))
    .firstOrFail()
  return tabCounts(DELIVERY_STEPS, (step) => Number(row[step]), {
    notInAll: FINISHED_STEPS,
    upTo,
  })
}
