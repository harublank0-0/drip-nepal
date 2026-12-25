import db from '@adonisjs/lucid/services/db'
import type { QueryClientContract, TransactionClientContract } from '@adonisjs/lucid/types/database'
import type { DatabaseQueryBuilderContract } from '@adonisjs/lucid/types/querybuilder'
import { InvariantViolation } from '#exceptions/programming_errors'
import { isShopOwnAccount } from '#modules/logistics/queries'
import type { LinePhoto } from '#modules/orders/domain/line_photo'
import type { OrderEventActorType } from '#shared/orders/event_source'
import type { SocialValues } from '#shared/ui/social_links'
import type { OrderStatus } from '#modules/orders/domain/order_status'
import { shopSocials, socialValuesOf } from '#modules/shops/queries'
import type { OrderVerificationMethod } from '#modules/orders/domain/order_verification_method'
import type { OrderVerificationStatus } from '#modules/orders/domain/order_verification_status'
import { missingCodStep, type CodMissingStep } from '#modules/orders/domain/cod_outcome'
import { UNFINISHED_COURIER_STATUSES } from '#modules/orders/domain/shipment_machine'
import type { ParcelStep } from '#modules/orders/domain/parcel_step'
import type { ShopOrderStatus } from '#modules/orders/domain/shop_order_status'
import { amountOfUnits } from '#modules/pricing/queries'
import { photosOf, shopOrderGoods, type LeadItem } from '#modules/orders/internal/line_photos'
import { orderSearchSql, type ShopOrderSearch } from '#modules/orders/internal/order_search'
import {
  RECIPIENT_MASK_SQL,
  recipientMaskSource,
  type RecipientMaskRow,
  type RecipientMaskSource,
} from '#modules/orders/internal/recipient_mask'
import { SOLD_SQL, type SalesChannel } from '#modules/orders/internal/shop_sales'
import { COD_MISSING_SQL, PARCEL_SQL } from '#modules/orders/internal/shop_work'
import { phoneBlindIndex } from '#modules/platform/crypto/blind_index'
import {
  COUNTED_UP_TO,
  readListPage,
  type ListEnd,
  type ListSeek,
} from '#modules/platform/list_page'
import {
  inListOrder,
  sortedColumn,
  sortedTime,
  tabCounts,
  type ListOrder,
  type TabCounts,
} from '#modules/platform/table_query'

/*
 * Reads of the `orders` tables for the HTTP layer and the modules that pass
 * checks into `logistics` and `shops` (docs/09 §3.9). Seller reads take the
 * resolved shop ID and only see a shop order once `acceptance_due_at` is set
 * (docs/04a §11 "Access"): anything else is simply not found (T-SEC-001).
 */

// The signed tracking link of a guest's order (R1-S part 5b): pure functions the
// order email and the tracking controller need (docs/09 §2.1).
export {
  ORDER_LINK_DAYS,
  orderLinkExpiry,
  signOrderLink,
  verifyOrderLink,
} from '#modules/orders/domain/order_link'

// The late-delivery flag of 05 §6.1 (R1-S part 5c): a pure function the customer's
// order transformer needs (docs/09 §2.1).
export { deliverBy, isShopOrderLate, type LateCheck } from '#modules/orders/domain/late_delivery'

// The seller's contact window of 07 §5.2 (R1-S part 6a): pure functions the seller's
// order transformer needs (docs/09 §2.1).
export {
  CONTACT_WINDOW_DAYS,
  contactWindowOpen,
  showsRecipient,
  type ContactWindowCheck,
} from '#modules/orders/domain/contact_window'

// What the order texts need, the recipient's number among it: the reader that may
// decrypt it lives in internal/ (07 §5.5).
export {
  orderText,
  parcelText,
  type OrderText,
  type ParcelText,
} from '#modules/orders/internal/order_text'

// What a shop sold: the one calculation of the dashboard, the reports and their CSV (vendor
// workspace part V1).
export {
  averageOrder,
  bestSellers,
  SALES_CHANNELS,
  shopSales,
  unitsSoldOf,
  type SalesBucket,
  type SalesChannel,
  type SalesFilters,
  type SizeSales,
  type SalesTotals,
} from '#modules/orders/internal/shop_sales'

// What the reports say beside the sales by day, and the lines of their CSV (part V6a).
export {
  deliveryOutcomes,
  orderOutcomes,
  saleLines,
  sizeSales,
  type DeliveryOutcomes,
  type OrderOutcomes,
  type ReportSizeSales,
  type SaleLine,
} from '#modules/orders/internal/shop_report'

// The work that waits for a shop, each kind counted as the orders list filters it (part V2).
export { shopWork, type ShopWork, type ShopWorkKind } from '#modules/orders/internal/shop_work'
export { shopCash, type ShopCash } from '#modules/orders/internal/shop_cash'
export {
  SHOP_CASH_SORTS,
  shopCashLines,
  shopCashList,
  shopCashTotals,
  type CashTotal,
  type ShopCashOrder,
  type ShopCashSort,
} from '#modules/orders/internal/shop_cash_orders'

// The shop's parcels, by what each still needs (part V4a).
export {
  SHOP_PARCEL_SORTS,
  shopParcelCounts,
  shopParcelList,
  type ShopParcel,
  type ShopParcelFilters,
  type ShopParcelSort,
} from '#modules/orders/internal/shop_parcels'

// The comments on a shop order, the team's and those the courier reads (part V4b).
export {
  commentedShopOrder,
  shopOrderComments,
  type CommentedShopOrder,
  type ShopOrderComment,
} from '#modules/orders/internal/order_comments'
export type { ShopOrderSearch } from '#modules/orders/internal/order_search'
export type { RecipientMaskSource } from '#modules/orders/internal/recipient_mask'

// The values of `shop_orders.status`, the `status` filter of `listShopOrders` (06 §6.3).
export { SHOP_ORDER_STATUSES } from '#modules/orders/domain/shop_order_status'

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
 *   `orders_cod_open_idx`, and that still have a shop order the customer is
 *   waiting on, as by phone, or one that is `accepted` and whose cash the
 *   shop recorded as `not_collected`: a customer who did not pay is held back
 *   until that is settled (product owner decision, 2026-12-24). A delivered
 *   one whose cash is not recorded yet does not count, since that is the
 *   shop's to do.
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

// A shop order of the order `o` whose parcel the customer is still waiting for.
function waitingShopOrder(waiting: DatabaseQueryBuilderContract) {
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
}

export async function openCodOrdersOfAccount(
  userId: string,
  options: CountOptions = {}
): Promise<number> {
  const client = options.client ?? db
  const row: { count: number } | null = await client
    .from('orders as o')
    .where('o.customer_user_id', userId)
    .where('o.payment_method', 'cod')
    .whereIn('o.status', ['placed', 'in_progress'])
    .where((open) => {
      open.whereExists(waitingShopOrder).orWhereExists((unpaid) => {
        unpaid
          .from('shop_orders as so')
          .join('payments as p', 'p.shop_order_id', 'so.id')
          .whereColumn('so.order_id', 'o.id')
          .where('so.status', 'accepted')
          .where('p.method', 'cod')
          .where('p.status', 'not_collected')
      })
    })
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
    .whereExists(waitingShopOrder)
    .select(db.raw('count(*)::int AS count'))
    .first()
  return row?.count ?? 0
}

// Reads inside the caller's transaction when `client` is given.
type ReadOptions = { client?: Reader }

/*
 * What the order-placed emails read (01 AC-FR-NOT-002-1, AC-FR-NOT-002-2; 05
 * §4.3 step 9, §4.7; 04a §14.3; R1-S part 4f-iii), for the `notifications`
 * jobs. They read when they run, never from the job payload, so the body is
 * never stored and an address is never copied into a job (docs/07 §3.8).
 *
 * - `orderRecipient`: who the customer's email goes to. `customer_email_snapshot`
 *   is the account email at placement, or the email a guest gave; it is null
 *   for a guest who gave none, and after the anonymisation or the retention
 *   redaction of the order (04a §11.1). The customer's ID is null for a
 *   guest. Null for a missing order.
 * - `shopOrderRecipient`: the shop a shop order belongs to. Null for a missing
 *   shop order.
 * - `orderEmail`: the customer's email, grouped by shop: each shop order's
 *   snapshots (the shop's name at placement, the fee, the total and the
 *   estimate as placed) and its lines. The order's lines are the snapshots of
 *   `order_items`, so a renamed product still prints its old title. It also
 *   returns `placed_at`, from which a guest's tracking link expires (R1-S part 5b).
 * - `shopOrderEmail`: one shop order for its shop's email, with the same line
 *   snapshots.
 * - `orderConfirmation`: the order-complete page's read (R1-S part 4g-i), the
 *   same snapshots as `orderEmail` for the order the caller owns, found by its
 *   number: a signed-in customer's by their account, a guest's only among
 *   the orders with no account. The caller proves the guest's right to the
 *   number (the session's list, `controllers/support/guest_orders.ts`); this
 *   read only keeps a guest to guest orders and an account to its own. Each
 *   shop order has its live shipment's status and its COD payment's, which say
 *   whether its cash is still to pay.
 * - `trackedOrder`: the tracking page's read (R1-S part 5a), `orderConfirmation`
 *   plus each shop order's live shipment and the order's customer-visible
 *   timeline, found by the same rule. `guestOrderNumberByPhone` is the order
 *   lookup that gives a guest's session the right to read such a page, and
 *   `isGuestOrder` the check of the email's signed link that gives the same
 *   right (part 5b).
 *
 * Neither email reads a recipient name, phone or street: those are encrypted
 * in the order's address snapshot and no email prints them (07 §5.2). The only
 * place read from it is the district's English name, which the snapshot copies
 * in the clear (04a §11.1). Amounts are whole paisa. `client` reads inside the
 * caller's transaction (docs/09 §3.9).
 */
export type OrderRecipient = {
  id: string
  customerUserId: string | null
  email: string | null
}

export async function orderRecipient(
  orderId: string,
  options: ReadOptions = {}
): Promise<OrderRecipient | null> {
  const client = options.client ?? db
  const row: {
    id: string
    customer_user_id: string | null
    customer_email_snapshot: string | null
  } | null = await client
    .from('orders')
    .where('id', orderId)
    .select('id', 'customer_user_id', 'customer_email_snapshot')
    .first()
  if (!row) return null
  return {
    id: row.id,
    customerUserId: row.customer_user_id,
    email: row.customer_email_snapshot,
  }
}

export async function shopOrderRecipient(
  shopOrderId: string,
  options: ReadOptions = {}
): Promise<{ id: string; shopId: string } | null> {
  const client = options.client ?? db
  const row: { id: string; shop_id: string } | null = await client
    .from('shop_orders')
    .where('id', shopOrderId)
    .select('id', 'shop_id')
    .first()
  return row ? { id: row.id, shopId: row.shop_id } : null
}

export type OrderEmailLine = {
  title: string
  // The snapshot's label; an empty string for a default variant (04a §11.3).
  variantLabel: string
  quantity: number
  lineTotalMinor: number
}

export type OrderEmailShopOrder = {
  id: string
  number: string
  shopName: string
  shippingFeeMinor: number
  totalMinor: number
  estMinDays: number
  estMaxDays: number
  lines: OrderEmailLine[]
}

export type OrderEmail = {
  id: string
  number: string
  // When the order was placed; a guest's tracking link expires `ORDER_LINK_DAYS` after it.
  placedAt: Date
  customerUserId: string | null
  email: string | null
  districtName: string | null
  grandTotalMinor: number
  // Something of it is still coming: not every shop order is cancelled or rejected.
  live: boolean
  // In the order of the shop orders' positions (`<order number>-1`, `-2`, ...).
  shopOrders: OrderEmailShopOrder[]
}

type LineRow = {
  id: string
  shop_order_id: string
  product_title_snapshot: string
  variant_label_snapshot: string
  quantity: number
  rejected_quantity: number
  line_total_minor: string | number
  variant_id: string
  image_url_snapshot: string | null
}

const toLine = (row: LineRow): OrderEmailLine => ({
  title: row.product_title_snapshot,
  variantLabel: row.variant_label_snapshot,
  quantity: row.quantity,
  lineTotalMinor: Number(row.line_total_minor),
})

// What the courier collects for the shop order `so`: its total less the units rejected (05 §3.6).
const COD_AMOUNT_SQL = `(SELECT cp.amount_minor FROM payments AS cp
  WHERE cp.shop_order_id = so.id AND cp.method = 'cod')`
const COD_AMOUNT_COLUMN_SQL = `${COD_AMOUNT_SQL} AS cod_amount_minor`

// The total an order list shows for `so`, as `notSuppliedJson` and the page work it out: an order
// that ended keeps its total as placed.
const TOTAL_NOW_SQL = `(CASE WHEN so.status IN ('rejected', 'cancelled') THEN so.total_minor
  ELSE COALESCE(${COD_AMOUNT_SQL}, so.total_minor) END)`

// What the units the shop rejected take off the line, `A(rejected)` of docs/05 §3.2.
const rejectedMinor = (row: LineRow) =>
  amountOfUnits(
    { lineTotalMinor: Number(row.line_total_minor), quantity: row.quantity },
    row.rejected_quantity
  )

// The lines of an order or of one shop order, in the order they were inserted (`uuidv7` IDs follow it).
async function linesOf(client: Reader, column: 'order_id' | 'shop_order_id', id: string) {
  const rows: LineRow[] = await client
    .from('order_items')
    .where(column, id)
    .orderBy('created_at', 'asc')
    .orderBy('id', 'asc')
    .select(
      'id',
      'shop_order_id',
      'product_title_snapshot',
      'variant_label_snapshot',
      'quantity',
      'rejected_quantity',
      'line_total_minor',
      'variant_id',
      'image_url_snapshot'
    )
  return rows
}

export type OrderConfirmationShopOrder = Omit<OrderEmailShopOrder, 'lines'> & {
  // The pages' lines carry a photo, and their shop its social links; the email's do not ask.
  // `quantity` is as placed; `rejectedQuantity` of them the shop could not supply (05 §3.6).
  lines: (OrderEmailLine & { rejectedQuantity: number; image?: LinePhoto })[]
  social?: SocialValues
  status: ShopOrderStatus
  // When the shop must answer by; null until the shop order is awaiting acceptance.
  acceptanceDueAt: Date | null
}

// The shop orders of an order in the order of their positions, each with its lines (email and page).
async function shopOrdersOf(
  client: Reader,
  orderId: string,
  { page = false }: { page?: boolean } = {}
): Promise<OrderConfirmationShopOrder[]> {
  const shopOrders: {
    id: string
    number: string
    shop_id: string
    shop_name_snapshot: string
    shipping_fee_minor: string | number
    total_minor: string | number
    est_min_days_snapshot: number
    est_max_days_snapshot: number
    status: ShopOrderStatus
    acceptance_due_at: Date | null
  }[] = await client
    .from('shop_orders')
    .where('order_id', orderId)
    .orderByRaw('length(number), number')
    .select(
      'id',
      'number',
      'shop_id',
      'shop_name_snapshot',
      'shipping_fee_minor',
      'total_minor',
      'est_min_days_snapshot',
      'est_max_days_snapshot',
      'status',
      'acceptance_due_at'
    )
  const lines = await linesOf(client, 'order_id', orderId)
  const images = page ? await photosOf(client, lines) : null
  const socials = page
    ? await shopSocials(
        shopOrders.map((shopOrder) => shopOrder.shop_id),
        { client }
      )
    : null
  const withPhotos = lines.map((row, index) => ({
    shop_order_id: row.shop_order_id,
    line: {
      ...toLine(row),
      rejectedQuantity: row.rejected_quantity,
      ...(images ? { image: images[index] } : {}),
    },
  }))
  return shopOrders.map((shopOrder) => ({
    id: shopOrder.id,
    number: shopOrder.number,
    shopName: shopOrder.shop_name_snapshot,
    shippingFeeMinor: Number(shopOrder.shipping_fee_minor),
    totalMinor: Number(shopOrder.total_minor),
    estMinDays: shopOrder.est_min_days_snapshot,
    estMaxDays: shopOrder.est_max_days_snapshot,
    status: shopOrder.status,
    acceptanceDueAt: shopOrder.acceptance_due_at,
    lines: withPhotos.filter((one) => one.shop_order_id === shopOrder.id).map((one) => one.line),
    ...(socials ? { social: socials.get(shopOrder.shop_id) } : {}),
  }))
}

// What the email prints of a shop order: the snapshots and the lines, not the acceptance time.
// A shop order that was neither cancelled nor rejected, as the order's text asks (`order_text.ts`).
const stillLive = (status: ShopOrderStatus) => status !== 'cancelled' && status !== 'rejected'

const toEmailShopOrder = (shopOrder: OrderConfirmationShopOrder): OrderEmailShopOrder => ({
  id: shopOrder.id,
  number: shopOrder.number,
  shopName: shopOrder.shopName,
  shippingFeeMinor: shopOrder.shippingFeeMinor,
  totalMinor: shopOrder.totalMinor,
  estMinDays: shopOrder.estMinDays,
  estMaxDays: shopOrder.estMaxDays,
  lines: shopOrder.lines,
})

export async function orderEmail(
  orderId: string,
  options: ReadOptions = {}
): Promise<OrderEmail | null> {
  const client = options.client ?? db
  const order: {
    id: string
    number: string
    placed_at: Date
    customer_user_id: string | null
    customer_email_snapshot: string | null
    grand_total_minor: string | number
    district_name: string | null
  } | null = await client
    .from('orders')
    .where('id', orderId)
    .select(
      'id',
      'number',
      'placed_at',
      'customer_user_id',
      'customer_email_snapshot',
      'grand_total_minor'
    )
    .select(db.raw(`shipping_address ->> 'district_name_en' AS district_name`))
    .first()
  if (!order) return null

  const shopOrders = await shopOrdersOf(client, orderId)
  return {
    id: order.id,
    number: order.number,
    placedAt: order.placed_at,
    customerUserId: order.customer_user_id,
    email: order.customer_email_snapshot,
    districtName: order.district_name,
    grandTotalMinor: Number(order.grand_total_minor),
    live: shopOrders.some((shopOrder) => stillLive(shopOrder.status)),
    shopOrders: shopOrders.map(toEmailShopOrder),
  }
}

// What the order-complete and tracking pages print of the order itself, before its shop orders.
export type OrderHead = {
  number: string
  placedAt: Date
  paymentMethod: string
  // Whether a confirmation email address is on the order; the address itself is never returned.
  hasEmail: boolean
  districtName: string | null
  grandTotalMinor: number
  // For an order from a store's own cart, that store's slug while the store is open (01 FR-SHOP-016);
  // null for any other. It says where the order's pages belong and is in no page's props.
  storeSlug: string | null
}

export type OrderConfirmation = OrderHead & {
  // In the order of the shop orders' positions (`<order number>-1`, `-2`, ...).
  shopOrders: (OrderConfirmationShopOrder & {
    // Its live shipment's status, null before it has one, and its COD payment's (05 §6.3, §6.5):
    // whether the page still says when the package comes and asks for its cash.
    shipmentStatus: string | null
    cod: CodPart | null
  })[]
}

/*
 * The order of `number` that `owner` owns, without its shop orders: the customer's
 * own orders, or, when `customerUserId` is null, the orders placed without an
 * account. Anything else is null, so an unknown number, another customer's
 * order, a guest order read by an account and an account order read as a guest's
 * are all the same miss (T-SEC-001). It reads the order's clear snapshots only;
 * the recipient's name, phone and street stay sealed (07 §5.2). The head of
 * `orderConfirmation` and of `trackedOrder`, which differ only in what they add.
 */
async function ownedOrderHead(
  client: Reader,
  number: string,
  owner: { customerUserId: string | null }
): Promise<{ id: string; head: OrderHead } | null> {
  const order: {
    id: string
    number: string
    placed_at: Date
    payment_method: string
    has_email: boolean
    grand_total_minor: string | number
    district_name: string | null
    store_slug: string | null
  } | null = await client
    .from('orders')
    .where('number', number)
    .where((owned) => {
      if (owner.customerUserId === null) owned.whereNull('customer_user_id')
      else owned.where('customer_user_id', owner.customerUserId)
    })
    .select('id', 'number', 'placed_at', 'payment_method', 'grand_total_minor')
    .select(db.raw('customer_email_snapshot IS NOT NULL AS has_email'))
    .select(db.raw(`shipping_address ->> 'district_name_en' AS district_name`))
    // An order from a store's own cart has that store's one shop order (05 §4.3).
    .select(
      db.raw(
        `CASE WHEN purchase_channel = 'storefront' THEN (
           SELECT s.slug
             FROM shop_orders so
             JOIN shops s ON s.id = so.shop_id
            WHERE so.order_id = orders.id AND s.status = 'active'
              AND s.storefront_published_at IS NOT NULL
            LIMIT 1) END AS store_slug`
      )
    )
    .first()
  if (!order) return null
  return {
    id: order.id,
    head: {
      storeSlug: order.store_slug,
      number: order.number,
      placedAt: order.placed_at,
      paymentMethod: order.payment_method,
      hasEmail: order.has_email,
      districtName: order.district_name,
      grandTotalMinor: Number(order.grand_total_minor),
    },
  }
}

export async function orderConfirmation(
  number: string,
  owner: { customerUserId: string | null },
  options: ReadOptions = {}
): Promise<OrderConfirmation | null> {
  const client = options.client ?? db
  const order = await ownedOrderHead(client, number, owner)
  if (!order) return null
  const shopOrders = await shopOrdersOf(client, order.id, { page: true })
  const shipments = await liveShipmentsByShopOrder(
    client,
    shopOrders.map((shopOrder) => shopOrder.id)
  )
  const codOf = await codPartsOf(client, order.id)
  return {
    ...order.head,
    shopOrders: shopOrders.map((shopOrder) => ({
      ...shopOrder,
      shipmentStatus: shipments.get(shopOrder.id)?.status ?? null,
      cod: codOf.get(shopOrder.id) ?? null,
    })),
  }
}

// A shop order's COD payment (05 §6.5): its status, and what the courier collects, which a
// rejection of some items lowers (05 §3.6).
export type CodPart = { status: string; amountMinor: number }

// The COD payment of each shop order of the order, by the shop order's ID.
async function codPartsOf(client: Reader, orderId: string): Promise<Map<string, CodPart>> {
  const payments: { shop_order_id: string; status: string; amount_minor: string | number }[] =
    await client
      .from('payments')
      .where({ order_id: orderId, method: 'cod' })
      .select('shop_order_id', 'status', 'amount_minor')
  return new Map(
    payments.map((payment) => [
      payment.shop_order_id,
      { status: payment.status, amountMinor: Number(payment.amount_minor) },
    ])
  )
}

/*
 * The tracking page's read (`/track/{orderNumber}`, 02 J-07 steps 1 and 2; 01
 * §4.7; 07 §4.6; R1-S part 5a): everything `orderConfirmation` has, the same
 * head and the same shop orders with their lines, found the same way (`owner`
 * as there; the caller proves a guest's right to the number), plus, for each
 * shop order, its live shipment and, for the order, its customer-visible
 * timeline.
 *
 * - The live shipment is the one `liveShipmentOf` finds, for every shop order
 *   in one read: not `cancelled`, one per shop order in R1 (A-28; the newest
 *   if a later release keeps more). Only what the customer is shown is read:
 *   the status, the courier's name, the tracking number and link, and the
 *   shipped and delivered times. The status is the row's own; the page's
 *   transformer reduces it to what the customer is told.
 * - The shop's slug and status are the shop's now (`shopsOfShopOrders`, one read for the page's shop
 *   orders): the slug names each package's Chat button, and the status is turned into the one fact
 *   the page may have, whether the shop takes chats (`shopsActiveJson`, the rule of the account
 *   order page too); the status itself never reaches the page (07 §4.4).
 * - The timeline is the order's `order_events` with `visibility = 'customer'`
 *   (04a §11.4), except the parent's own `order.status_changed` (`UNLISTED_CUSTOMER_EVENTS`),
 *   oldest first (`created_at`, then `id`, which follows time):
 *   each one's `type`, its time and the number of the shop order it concerns,
 *   null for an order-level event. Neither `data`, nor the actor, nor a
 *   `shop` or `internal` row is read, so no free text and no contact data can
 *   reach the page.
 */
export type TrackedShipment = {
  status: string
  // `shipments.cancel_requested_by`: whether the courier was asked to cancel, and by whom.
  cancelRequestedBy: string | null
  courierName: string | null
  trackingNumber: string | null
  trackingUrl: string | null
  shippedAt: Date | null
  deliveredAt: Date | null
}

export type TrackedShopOrder = OrderConfirmationShopOrder & {
  shipment: TrackedShipment | null
  // Its COD payment; null for any other method.
  cod: CodPart | null
  // The shop's slug now, which names the package's Chat button, and its status now, which only
  // `shopsActiveJson` reads, to tell the page whether the shop takes chats (07 §4.4).
  shopSlug: string
  shopStatus: string
}

export type TrackedEvent = {
  type: string
  at: Date
  shopOrderNumber: string | null
}

export type TrackedOrder = OrderHead & {
  shopOrders: TrackedShopOrder[]
  events: TrackedEvent[]
}

// The shop order's live parcel now, for a notice that may have been overtaken before it is sent.
export async function liveParcel(shopOrderId: string, options: ReadOptions = {}) {
  const found = await liveShipmentsByShopOrder(options.client ?? db, [shopOrderId])
  return found.get(shopOrderId) ?? null
}

/*
 * A parcel as the shop's notice of it reads it just before it is sent (05 §6.3): whether there is
 * still something for the shop to do, and why the courier refused the booking. A null
 * `failureCode` is a failure the courier did not refuse, as on the seller's order page.
 */
export type ParcelNotice = {
  shopOrderId: string
  // The shop order has ended, so nothing is left to do.
  ended: boolean
  status: string
  failureCode: string | null
}

export async function parcelNoticeOf(
  shipmentId: string,
  options: ReadOptions = {}
): Promise<ParcelNotice | null> {
  const client = options.client ?? db
  const row: { shop_order_id: string; status: string; shop_order_status: string } | null =
    await client
      .from('shipments as s')
      .join('shop_orders as so', 'so.id', 's.shop_order_id')
      .where('s.id', shipmentId)
      .select('s.shop_order_id', 's.status', 'so.status as shop_order_status')
      .first()
  if (!row) return null
  const attempt: { outcome: string; error_code: string | null } | null = await client
    .from('shipment_booking_attempts')
    .where({ shipment_id: shipmentId, kind: 'book' })
    .orderBy('attempt_no', 'desc')
    .select('outcome', 'error_code')
    .first()
  return {
    shopOrderId: row.shop_order_id,
    ended: ['cancelled', 'rejected', 'completed'].includes(row.shop_order_status),
    status: row.status,
    failureCode: attempt?.outcome === 'refused' ? attempt.error_code : null,
  }
}

async function liveShipmentsByShopOrder(
  client: Reader,
  shopOrderIds: string[]
): Promise<Map<string, TrackedShipment>> {
  if (shopOrderIds.length === 0) return new Map()
  const rows: {
    shop_order_id: string
    status: string
    courier_name: string | null
    tracking_number: string | null
    tracking_url: string | null
    shipped_at: Date | null
    delivered_at: Date | null
    cancel_requested_by: string | null
  }[] = await client
    .from('shipments')
    .whereIn('shop_order_id', shopOrderIds)
    .whereNot('status', 'cancelled')
    .orderBy('created_at', 'asc')
    .orderBy('id', 'asc')
    .select(
      'shop_order_id',
      'status',
      'courier_name',
      'tracking_number',
      'tracking_url',
      'shipped_at',
      'delivered_at',
      'cancel_requested_by'
    )
  // Ascending, so a later row replaces an earlier one: the newest live shipment is the one shown.
  return new Map(
    rows.map((row) => [
      row.shop_order_id,
      {
        status: row.status,
        courierName: row.courier_name,
        trackingNumber: row.tracking_number,
        trackingUrl: row.tracking_url,
        shippedAt: row.shipped_at,
        deliveredAt: row.delivered_at,
        cancelRequestedBy: row.cancel_requested_by,
      },
    ])
  )
}

/*
 * Customer-visible events the customer's order pages do not list (R1-S part 6b-i):
 * `order.status_changed` is the parent's own status change, written when a shop order
 * decision changes the parent's status (05 §6.2), and the shop order's event of the same decision
 * (`shop_order.accepted`, `shop_order.rejected`) already tells the customer, so a line "The order was updated" beside
 * it would only repeat it. The event stays `customer`-visible for the record (04a §11.4).
 */
const UNLISTED_CUSTOMER_EVENTS = ['order.status_changed']

async function customerEventsOf(client: Reader, orderId: string): Promise<TrackedEvent[]> {
  const rows: { type: string; created_at: Date; shop_order_number: string | null }[] = await client
    .from('order_events as e')
    .leftJoin('shop_orders as so', 'so.id', 'e.shop_order_id')
    .where('e.order_id', orderId)
    .where('e.visibility', 'customer')
    .whereNotIn('e.type', UNLISTED_CUSTOMER_EVENTS)
    .orderBy('e.created_at', 'asc')
    .orderBy('e.id', 'asc')
    .select('e.type', 'e.created_at', 'so.number as shop_order_number')
  return rows.map((row) => ({
    type: row.type,
    at: row.created_at,
    shopOrderNumber: row.shop_order_number,
  }))
}

// The shop of each shop order as it is now: its slug and status, by the shop order's ID.
async function shopsOfShopOrders(
  client: Reader,
  shopOrderIds: string[]
): Promise<Map<string, { slug: string; status: string }>> {
  if (shopOrderIds.length === 0) return new Map()
  const rows: { shop_order_id: string; slug: string; status: string }[] = await client
    .from('shop_orders as so')
    .join('shops as s', 's.id', 'so.shop_id')
    .whereIn('so.id', shopOrderIds)
    .select('so.id as shop_order_id', 's.slug', 's.status')
  return new Map(rows.map((row) => [row.shop_order_id, { slug: row.slug, status: row.status }]))
}

export async function trackedOrder(
  number: string,
  owner: { customerUserId: string | null },
  options: ReadOptions = {}
): Promise<TrackedOrder | null> {
  const client = options.client ?? db
  const order = await ownedOrderHead(client, number, owner)
  if (!order) return null
  const shopOrders = await shopOrdersOf(client, order.id, { page: true })
  const ids = shopOrders.map((shopOrder) => shopOrder.id)
  const shipments = await liveShipmentsByShopOrder(client, ids)
  const shops = await shopsOfShopOrders(client, ids)
  const codOf = await codPartsOf(client, order.id)
  return {
    ...order.head,
    shopOrders: shopOrders.map((shopOrder) => {
      const shop = shops.get(shopOrder.id)
      // The foreign key makes a shop order's shop always there.
      if (!shop) throw new InvariantViolation('the shop of a shop order was not found')
      return {
        ...shopOrder,
        shipment: shipments.get(shopOrder.id) ?? null,
        cod: codOf.get(shopOrder.id) ?? null,
        shopSlug: shop.slug,
        shopStatus: shop.status,
      }
    }),
    events: await customerEventsOf(client, order.id),
  }
}

/*
 * The signed-in customer's orders (`listMyOrders`, `/account/orders`; 06 §13.4; 02
 * J-07 step 1; 01 FR-ORD-001; R1-S part 5c): the orders whose `customer_user_id`
 * is the caller's, in the query (07 §4.6), so another customer's order and a guest
 * order are never read (T-SEC-002). Newest first by `(placed_at, id)`, the order of
 * `orders_customer_list_idx`, one cursor page at a time (06 §6.2): `seek` is the
 * last row's `placed_at` (RFC 3339 UTC with microseconds, `sort_key`) and ID.
 * Each order carries its number, time, derived status (05 §6.2), grand total and
 * its shop orders' numbers and statuses, in the order of their positions, with each one's total
 * as placed and what its COD payment asks for, from which the list says what a rejection of some
 * items took off (05 §3.6); nothing of the address, the lines or the account.
 */
export type MyOrderShopOrder = {
  number: string
  status: ShopOrderStatus
  totalMinor: number
  cod: { amountMinor: number } | null
}

export type MyOrder = {
  number: string
  placedAt: Date
  status: OrderStatus
  grandTotalMinor: number
  shopOrders: MyOrderShopOrder[]
}

export async function myOrders(
  filters: {
    customerUserId: string
    limit: number
    seek: { key: string; id: string } | null
  },
  options: ReadOptions = {}
): Promise<{ items: MyOrder[]; last: { key: string; id: string } | null }> {
  const client = options.client ?? db
  const query = client
    .from('orders')
    .where('customer_user_id', filters.customerUserId)
    .select('id', 'number', 'placed_at', 'status', 'grand_total_minor')
    .select(
      db.raw(`to_char(placed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS sort_key`)
    )
    .orderBy('placed_at', 'desc')
    .orderBy('id', 'desc')
    .limit(filters.limit + 1)
  if (filters.seek) {
    query.whereRaw('(placed_at, id) < (?::timestamptz, ?::uuid)', [
      filters.seek.key,
      filters.seek.id,
    ])
  }
  const rows: {
    id: string
    number: string
    placed_at: Date
    status: OrderStatus
    grand_total_minor: string | number
    sort_key: string
  }[] = await query
  const page = rows.slice(0, filters.limit)
  const last = rows.length > filters.limit ? rows[filters.limit - 1] : null
  const shopOrders: {
    order_id: string
    number: string
    status: ShopOrderStatus
    total_minor: string | number
    cod_amount_minor: string | number | null
  }[] =
    page.length === 0
      ? []
      : await client
          .from('shop_orders as so')
          .whereIn(
            'so.order_id',
            page.map((row) => row.id)
          )
          .orderByRaw('length(so.number), so.number')
          .select('so.order_id', 'so.number', 'so.status', 'so.total_minor')
          .select(db.raw(COD_AMOUNT_COLUMN_SQL))
  return {
    items: page.map((row) => ({
      number: row.number,
      placedAt: row.placed_at,
      status: row.status,
      grandTotalMinor: Number(row.grand_total_minor),
      shopOrders: shopOrders
        .filter((shopOrder) => shopOrder.order_id === row.id)
        .map((shopOrder) => ({
          number: shopOrder.number,
          status: shopOrder.status,
          totalMinor: Number(shopOrder.total_minor),
          cod:
            shopOrder.cod_amount_minor === null
              ? null
              : { amountMinor: Number(shopOrder.cod_amount_minor) },
        })),
    })),
    last: last ? { key: last.sort_key, id: last.id } : null,
  }
}

/*
 * One order of the signed-in customer (`getMyOrder`, `/account/orders/{orderNumber}`;
 * 06 §13.4, §14.5; 02 J-07 step 2; R1-S part 5c), found by its number with
 * `customer_user_id` in the query (07 §4.6), so another customer's order, a guest
 * order and an unknown number are the same null (T-SEC-002). `customerUserId` is
 * required: a guest never reads through here.
 *
 * - The order: its number, derived status, time, method and grand total, and the
 *   members of its address snapshot (04a §11.1) that the customer is shown: the
 *   recipient's name, area and landmark as ciphertext, which only the customer's
 *   order transformer opens (07 §5.5), the phone's last four digits, the ward, and
 *   the English names of the province, district and local level, the code
 *   standing in for a name the snapshot does not have. The recipient phone's
 *   ciphertext is not read. A member the retention redaction nulled (04 §19.2) is
 *   null.
 * - Each shop order, in the order of its position: its number, status and promise
 *   (`est_max_days_snapshot`), the shop's current slug and name (`ShopSummary`), its
 *   lines (title and label snapshots, quantity, rejected quantity, unit price), its
 *   live shipment (`liveShipmentsByShopOrder`, as the tracking page reads it), its
 *   COD payment (method, status and the amount the courier collects, 04a §12.1)
 *   and its customer-visible timeline: the `customer` events of the shop order
 *   and the order-level ones (`order.placed`), oldest first, each its type and
 *   time only. `enteredAwaitingAcceptanceAt` is the start of 05 §6.1's late rule:
 *   `placed_at` for COD; a gateway order (R1.1) will read its capture, and is null
 *   until then.
 *
 * Nothing else is read: no IDs leave this function, no `customer_user_id`, no
 * commission, no `data` or actor of an event, no `internal` or `shop` event. In
 * R1-S every order is COD and every shop order has its COD payment (05 §4.3 step
 * 9), so one without is a fault (`InvariantViolation`).
 */
export type CustomerOrderAddress = {
  recipientNameEnc: string | null
  recipientPhoneLast4: string | null
  province: string
  district: string
  localLevel: string
  wardNo: number
  areaToleEnc: string | null
  streetLandmarkEnc: string | null
}

export type CustomerOrderItem = {
  title: string
  // The snapshot's label; an empty string for a default variant (04a §11.3).
  variantLabel: string
  quantity: number
  rejectedQuantity: number
  unitPriceMinor: number
  image: LinePhoto
}

export type CustomerOrderPayment = { method: string; status: string; amountMinor: number }

export type CustomerShopOrder = {
  number: string
  status: ShopOrderStatus
  shopSlug: string
  shopName: string
  // `shops.status` now: only `shopsActiveJson` reads it, to tell the account page whether the shop takes chats.
  shopStatus: string
  social: SocialValues
  totalMinor: number
  shippingFeeMinor: number
  estMinDays: number
  estMaxDays: number
  acceptanceDueAt: Date | null
  enteredAwaitingAcceptanceAt: Date | null
  items: CustomerOrderItem[]
  shipment: TrackedShipment | null
  payment: CustomerOrderPayment
  events: { type: string; at: Date }[]
}

export type CustomerOrder = {
  number: string
  status: OrderStatus
  placedAt: Date
  paymentMethod: string
  grandTotalMinor: number
  address: CustomerOrderAddress
  // In the order of the shop orders' positions (`<order number>-1`, `-2`, ...).
  shopOrders: CustomerShopOrder[]
}

export async function customerOrder(
  number: string,
  customerUserId: string,
  options: ReadOptions = {}
): Promise<CustomerOrder | null> {
  const client = options.client ?? db
  const order: {
    id: string
    number: string
    status: OrderStatus
    placed_at: Date
    payment_method: string
    grand_total_minor: string | number
    recipient_name_enc: string | null
    recipient_phone_last4: string | null
    province: string
    district: string
    local_level: string
    ward_no: number
    area_tole_enc: string | null
    street_landmark_enc: string | null
  } | null = await client
    .from('orders')
    .where('number', number)
    .where('customer_user_id', customerUserId)
    .select('id', 'number', 'status', 'placed_at', 'payment_method', 'grand_total_minor')
    .select(
      db.raw(`shipping_address ->> 'recipient_name_enc' AS recipient_name_enc,
        shipping_address ->> 'recipient_phone_last4' AS recipient_phone_last4,
        coalesce(shipping_address ->> 'province_name_en', shipping_address ->> 'province_code') AS province,
        coalesce(shipping_address ->> 'district_name_en', shipping_address ->> 'district_code') AS district,
        coalesce(shipping_address ->> 'local_level_name_en', shipping_address ->> 'local_level_code') AS local_level,
        (shipping_address ->> 'ward_no')::int AS ward_no,
        shipping_address ->> 'area_tole_enc' AS area_tole_enc,
        shipping_address ->> 'street_landmark_enc' AS street_landmark_enc`)
    )
    .first()
  if (!order) return null

  const shopOrders: {
    id: string
    number: string
    status: ShopOrderStatus
    total_minor: string | number
    shipping_fee_minor: string | number
    est_min_days_snapshot: number
    est_max_days_snapshot: number
    acceptance_due_at: Date | null
    shop_slug: string
    shop_name: string
    shop_status: string
    whatsapp_e164: string | null
    instagram_handle: string | null
    tiktok_handle: string | null
    facebook_page: string | null
  }[] = await client
    .from('shop_orders as so')
    .join('shops as s', 's.id', 'so.shop_id')
    .where('so.order_id', order.id)
    .orderByRaw('length(so.number), so.number')
    .select(
      'so.id',
      'so.number',
      'so.status',
      'so.total_minor',
      'so.shipping_fee_minor',
      'so.est_min_days_snapshot',
      'so.est_max_days_snapshot',
      'so.acceptance_due_at',
      's.slug as shop_slug',
      's.name as shop_name',
      's.status as shop_status',
      's.whatsapp_e164',
      's.instagram_handle',
      's.tiktok_handle',
      's.facebook_page'
    )
  const items: {
    shop_order_id: string
    product_title_snapshot: string
    variant_label_snapshot: string
    quantity: number
    rejected_quantity: number
    unit_price_minor: string | number
    variant_id: string
    image_url_snapshot: string | null
  }[] = await client
    .from('order_items')
    .where('order_id', order.id)
    .orderBy('created_at', 'asc')
    .orderBy('id', 'asc')
    .select(
      'shop_order_id',
      'product_title_snapshot',
      'variant_label_snapshot',
      'quantity',
      'rejected_quantity',
      'unit_price_minor',
      'variant_id',
      'image_url_snapshot'
    )
  const images = await photosOf(client, items)
  const imageOf = new Map(items.map((item, index) => [item, images[index]]))
  const shipments = await liveShipmentsByShopOrder(
    client,
    shopOrders.map((shopOrder) => shopOrder.id)
  )
  const payments: {
    shop_order_id: string
    method: string
    status: string
    amount_minor: string | number
  }[] = await client
    .from('payments')
    .where('order_id', order.id)
    .where('method', 'cod')
    .select('shop_order_id', 'method', 'status', 'amount_minor')
  const events: { shop_order_id: string | null; type: string; created_at: Date }[] = await client
    .from('order_events')
    .where('order_id', order.id)
    .where('visibility', 'customer')
    .whereNotIn('type', UNLISTED_CUSTOMER_EVENTS)
    .orderBy('created_at', 'asc')
    .orderBy('id', 'asc')
    .select('shop_order_id', 'type', 'created_at')

  const entered = order.payment_method === 'cod' ? order.placed_at : null
  return {
    number: order.number,
    status: order.status,
    placedAt: order.placed_at,
    paymentMethod: order.payment_method,
    grandTotalMinor: Number(order.grand_total_minor),
    address: {
      recipientNameEnc: order.recipient_name_enc,
      recipientPhoneLast4: order.recipient_phone_last4,
      province: order.province,
      district: order.district,
      localLevel: order.local_level,
      wardNo: Number(order.ward_no),
      areaToleEnc: order.area_tole_enc,
      streetLandmarkEnc: order.street_landmark_enc,
    },
    shopOrders: shopOrders.map((shopOrder) => {
      const payment = payments.find((row) => row.shop_order_id === shopOrder.id)
      if (!payment) throw new InvariantViolation(`shop order ${shopOrder.number} has no payment`)
      return {
        number: shopOrder.number,
        status: shopOrder.status,
        shopSlug: shopOrder.shop_slug,
        shopName: shopOrder.shop_name,
        shopStatus: shopOrder.shop_status,
        social: socialValuesOf(shopOrder),
        totalMinor: Number(shopOrder.total_minor),
        shippingFeeMinor: Number(shopOrder.shipping_fee_minor),
        estMinDays: shopOrder.est_min_days_snapshot,
        estMaxDays: shopOrder.est_max_days_snapshot,
        acceptanceDueAt: shopOrder.acceptance_due_at,
        enteredAwaitingAcceptanceAt: entered,
        items: items
          .filter((item) => item.shop_order_id === shopOrder.id)
          .map((item) => ({
            title: item.product_title_snapshot,
            variantLabel: item.variant_label_snapshot,
            quantity: item.quantity,
            rejectedQuantity: item.rejected_quantity,
            unitPriceMinor: Number(item.unit_price_minor),
            image: imageOf.get(item) ?? null,
          })),
        shipment: shipments.get(shopOrder.id) ?? null,
        payment: {
          method: payment.method,
          status: payment.status,
          amountMinor: Number(payment.amount_minor),
        },
        events: events
          .filter((event) => event.shop_order_id === null || event.shop_order_id === shopOrder.id)
          .map((event) => ({ type: event.type, at: event.created_at })),
      }
    }),
  }
}

/*
 * The guest order a buyer finds with its number and the phone number given at
 * checkout (`lookupOrder`, 01 §4.7, 07 §4.6; R1-S part 5a): the number of the
 * order that has this `number`, no account, and a `contact_phone_hash` equal to
 * the blind index of `phoneE164` (A-60: the hash `placeOrder` stores for a
 * guest's number). An account's order is never found, even with its recipient's
 * phone: its `customer_user_id` is set. Anything else is null, so an unknown
 * number and a wrong phone are the same miss. The blind index is computed first,
 * on every call, so a miss costs what a hit does. `number` is normalised by the
 * caller.
 */
export async function guestOrderNumberByPhone(
  number: string,
  phoneE164: string,
  options: ReadOptions = {}
): Promise<string | null> {
  const phoneHash = phoneBlindIndex(phoneE164)
  const client = options.client ?? db
  const row: { number: string } | null = await client
    .from('orders')
    .where('number', number)
    .whereNull('customer_user_id')
    .where('contact_phone_hash', phoneHash)
    .select('number')
    .first()
  return row ? row.number : null
}

/*
 * Whether `number` names an order placed without an account: the check of a
 * guest's signed tracking link (`TrackController.open`, 01 §4.7, 07 §4.6; R1-S
 * part 5b) before it gives the session the right to read the order. The token
 * proves the number was signed for a guest's email; this read keeps an account's
 * order, or a number that is no longer an order, from being opened by one.
 */
export async function isGuestOrder(number: string, options: ReadOptions = {}): Promise<boolean> {
  const client = options.client ?? db
  const row = await client
    .from('orders')
    .where('number', number)
    .whereNull('customer_user_id')
    .select('id')
    .first()
  return Boolean(row)
}

/*
 * The order the checkout page's own recovery looks for (docs/08 §11.4
 * "Checking your order…"; 02 J-05 Recovery row, AC-J05-12, AC-J05-18; 05 §8.3;
 * R1-S part 4g-iii-a). `/checkout` reads the customer's latest order itself, not
 * through `listMyOrders` (part 5c), which a guest cannot call and which has no
 * time window, as its `placed_order` prop, and the browser
 * reads it again with a partial reload when an answer was lost. It returns the
 * number, the time and the total, and nothing else of the order.
 *
 * - A signed-in customer: their newest order, through `orders_customer_list_idx`
 *   (`customer_user_id`, `placed_at DESC`, `id DESC`).
 * - A guest: the newest of the orders their session lists (`numbers`, the list
 *   `placeOrder` keeps, controllers/support/guest_orders.ts: five at most),
 *   among the orders with no account, so a number that names an account's order
 *   is a miss. A guest whose session lists none has no order and no query is made.
 * - Only an order placed within `PLACED_ORDER_WINDOW_HOURS` counts, the time a
 *   `placeOrder` key is kept (A-32): past it the same key could no longer replay
 *   the order, and the page no longer speaks of it. The window is counted on the
 *   database's clock, as `placed_at` is.
 * - Only an order from the same checkout counts (`shopId`, store part S3b): in a store of its own
 *   the orders placed in that store, on the marketplace's page the others, those from before the
 *   channel was recorded included. A cart is never converted by an order from another one, so any
 *   other order says nothing about it.
 */
export const PLACED_ORDER_WINDOW_HOURS = 72

export type RecentOrder = { number: string; placedAt: Date; grandTotalMinor: number }

export type RecentOrderOwner =
  | { kind: 'user'; userId: string }
  | { kind: 'guest'; numbers: readonly string[] }

export async function recentPlacedOrder(
  owner: RecentOrderOwner,
  options: ReadOptions & { shopId: string | null }
): Promise<RecentOrder | null> {
  if (owner.kind === 'guest' && owner.numbers.length === 0) return null
  const client = options.client ?? db
  const query = client
    .from('orders')
    .whereRaw('placed_at > now() - make_interval(hours => ?::int)', [PLACED_ORDER_WINDOW_HOURS])
    .orderBy('placed_at', 'desc')
    .orderBy('id', 'desc')
    .select('number', 'placed_at', 'grand_total_minor')
  if (owner.kind === 'user') query.where('customer_user_id', owner.userId)
  else query.whereNull('customer_user_id').whereIn('number', [...owner.numbers])
  if (options.shopId === null) {
    query.whereRaw(`purchase_channel IS DISTINCT FROM 'storefront'`)
  } else {
    query
      .where('purchase_channel', 'storefront')
      .whereRaw(
        'EXISTS (SELECT 1 FROM shop_orders so WHERE so.order_id = orders.id AND so.shop_id = ?)',
        [options.shopId]
      )
  }
  const row: { number: string; placed_at: Date; grand_total_minor: string | number } | null =
    await query.first()
  return row
    ? {
        number: row.number,
        placedAt: row.placed_at,
        grandTotalMinor: Number(row.grand_total_minor),
      }
    : null
}

export type ShopOrderEmail = {
  id: string
  number: string
  // Neither cancelled nor rejected.
  live: boolean
  shopId: string
  shopName: string
  // What the courier collects for this parcel, and the lines in it: as placed, less the units the
  // shop rejected (05 §3.6). A shop order rejected whole keeps both as placed.
  totalMinor: number
  districtName: string | null
  lines: OrderEmailLine[]
}

export async function shopOrderEmail(
  shopOrderId: string,
  options: ReadOptions = {}
): Promise<ShopOrderEmail | null> {
  const client = options.client ?? db
  const row: {
    id: string
    number: string
    status: ShopOrderStatus
    shop_id: string
    shop_name_snapshot: string
    total_minor: string | number
    district_name: string | null
  } | null = await client
    .from('shop_orders as so')
    .join('orders as o', 'o.id', 'so.order_id')
    .where('so.id', shopOrderId)
    .select('so.id', 'so.number', 'so.status', 'so.shop_id', 'so.shop_name_snapshot')
    .select('so.total_minor')
    .select(db.raw(`o.shipping_address ->> 'district_name_en' AS district_name`))
    .first()
  if (!row) return null
  const lines = await linesOf(client, 'shop_order_id', shopOrderId)
  const asPlaced = row.status === 'rejected'
  const off = asPlaced ? 0 : lines.reduce((sum, line) => sum + rejectedMinor(line), 0)
  return {
    id: row.id,
    number: row.number,
    live: stillLive(row.status),
    shopId: row.shop_id,
    shopName: row.shop_name_snapshot,
    totalMinor: Number(row.total_minor) - off,
    districtName: row.district_name,
    lines: asPlaced
      ? lines.map(toLine)
      : lines
          .filter((line) => line.rejected_quantity < line.quantity)
          .map((line) => ({
            ...toLine(line),
            quantity: line.quantity - line.rejected_quantity,
            lineTotalMinor: Number(line.line_total_minor) - rejectedMinor(line),
          })),
  }
}

/*
 * The seller's order queue (`listShopOrders`, `/seller/{shopSlug}/orders`; 06 §13.5,
 * §6.3; 02 J-12 step 2; 01 FR-ORD-008; R1-S part 6a): the shop orders of the resolved
 * shop that reached `awaiting_acceptance` (`acceptance_due_at IS NOT NULL`, 07 §5.2
 * rule 0), so an `awaiting_payment` shop order, or one cancelled from it, is never
 * listed and a `status` of `awaiting_payment` matches nothing. One cursor page at a
 * time (06 §6.2), forward or back (`readListPage`), in one of three orders, each either
 * way up (`SHOP_ORDER_SORTED`), with the row's ID to decide between equal values:
 *
 * - `created_desc` and `created_asc`, by `(created_at, id)`, the order of
 *   `shop_orders_seller_list_idx` (with `status`) and `shop_orders_seller_all_idx`
 *   (without);
 * - `total_desc` and `total_asc`, by `(TOTAL_NOW_SQL, id)`, the total the row shows: as placed, less
 *   the units rejected, unless the order ended;
 * - `due_asc` and `due_desc`, the new-orders tab (`status = 'awaiting_acceptance'` only,
 *   which the caller checks), by `(acceptance_due_at, id)`; it reads the `(shop_id,
 *   status)` prefix of the partial index and sorts in memory (04a §11.2).
 *
 * `sort_key` is the sort column as the cursor carries it: a time as RFC 3339 UTC with
 * microseconds, an amount as its digits. `search` finds an order by what a seller has at
 * hand, any of the three: the start of its number, the start of its live parcel's tracking
 * number, or the last four digits of the recipient's phone. Both starts are compared as
 * text and not as patterns, so `%` stands for itself. The four digits are those each row
 * shows anyway; a whole phone or a name is never searched (07 §5.2 rule 1).
 * `createdFrom` and `createdBefore` bound `created_at` (the caller turns the `from` and `to` dates
 * into this half-open range, 06 §3.3). `late` is the flag of 05 §6.1 for `now`,
 * written into the query (`LATE_SQL`), so the `late` filter is a condition of the
 * page's query and the cursor pages through the filtered rows; each row carries the
 * flag the same expression gives. It is `isShopOrderLate` in SQL: `awaiting_acceptance`
 * or `accepted`, no `delivered` shipment (`DELIVERED_SQL`: any shipment of the shop
 * order, not only the live one; the detail reads the same expression, so the list
 * and the detail always agree), and `now` at or after `placed_at` plus
 * `greatest(est_max_days_snapshot, 1)` periods of 24 hours, for a COD order; a
 * gateway order (R1.1) will read its capture and is never late until then.
 *
 * Each row carries what the queue shows and nothing else: the numbers, status,
 * placement time, deadline, flag, the units ordered less those rejected (`leadItemsOf`), the
 * total as placed, the COD payment's method, status and amount, the live shipment's status
 * (the newest that is not `cancelled`; null before acceptance), and the snapshot
 * members `recipient_masked` is made from: the name's ciphertext, of which the
 * seller's order transformer prints only the initial (07 §5.5), the district's
 * English name (or its code) and the phone's last four digits. Neither the phone's
 * ciphertext nor the street is read, so no list can hand out contact (07 §5.2 rule 1).
 * In R1-S every shop order has its COD payment (05 §4.3 step 9), so one without is a
 * fault (`InvariantViolation`).
 */
export const SHOP_ORDER_SORTS = [
  'created_desc',
  'created_asc',
  'total_desc',
  'total_asc',
  'due_asc',
  'due_desc',
] as const
export type ShopOrderSort = (typeof SHOP_ORDER_SORTS)[number]

/*
 * The late rule's shipment test, for the list and the detail alike: any `delivered`
 * shipment of the shop order `so`, not only the live one (a delivered shipment is
 * never cancelled, 05 §6.3, and R1 has one live shipment, A-28).
 */
const DELIVERED_SQL = `EXISTS (SELECT 1 FROM shipments AS ds WHERE ds.shop_order_id = so.id AND ds.status = 'delivered')`

// The late rule as a condition on `so`, with `now` as its one binding; fixed text only. It looks the
// order up only for an open shop order, so counting the thousands that are finished reads no order.
const LATE_SQL = `(so.status IN ('awaiting_acceptance', 'accepted')
  AND NOT ${DELIVERED_SQL}
  AND EXISTS (SELECT 1 FROM orders AS lo WHERE lo.id = so.order_id AND lo.payment_method = 'cod'
    AND ?::timestamptz >= lo.placed_at + make_interval(hours => 24 * greatest(so.est_max_days_snapshot, 1))))`
const LATE_COLUMN_SQL = `${LATE_SQL} AS late`
const NOT_LATE_SQL = `NOT ${LATE_SQL}`
const DELIVERED_COLUMN_SQL = `${DELIVERED_SQL} AS has_delivered_shipment`

// The channel is the order's, bought in one (05 §2); a condition on `so`, as the counts need it.
const channelSql = (is: 'IS NULL' | '= ?') =>
  `EXISTS (SELECT 1 FROM orders AS co WHERE co.id = so.order_id AND co.purchase_channel ${is})`

const CREATED = sortedTime('so.created_at', 'so.id')
const TOTAL = sortedColumn(TOTAL_NOW_SQL, 'so.id', 'bigint', `${TOTAL_NOW_SQL}::text`)
const DUE = sortedTime('so.acceptance_due_at', 'so.id')

const SHOP_ORDER_SORTED: Record<ShopOrderSort, ListOrder> = {
  created_desc: { by: CREATED, direction: 'desc' },
  created_asc: { by: CREATED, direction: 'asc' },
  total_desc: { by: TOTAL, direction: 'desc' },
  total_asc: { by: TOTAL, direction: 'asc' },
  due_asc: { by: DUE, direction: 'asc' },
  due_desc: { by: DUE, direction: 'desc' },
}

export type ShopOrderListItem = {
  number: string
  orderNumber: string
  status: ShopOrderStatus
  placedAt: Date
  acceptanceDueAt: Date
  late: boolean
  itemCount: number
  // The order's first line, by which the shop knows it at a glance.
  leadItem: LeadItem
  totalMinor: number
  payment: { method: string; status: string; amountMinor: number }
  shipmentStatus: string | null
  recipient: RecipientMaskSource
}

// The filters every tab of the table shares: all but the status.
export type ShopOrderTableFilters = {
  shopId: string
  search?: ShopOrderSearch
  createdFrom?: Date
  createdBefore?: Date
  late?: boolean
  parcel?: ParcelStep
  codMissing?: boolean
  // The orders that count as a sale (`shopSales`), and those of one channel.
  sold?: boolean
  channel?: SalesChannel
  now: Date
}

export type ShopOrderListFilters = ShopOrderTableFilters & {
  status?: ShopOrderStatus
  sort: ShopOrderSort
  limit: number
  seek: ListSeek | null
}

/*
 * The conditions of `ShopOrderTableFilters` on `so`, as text with its bindings, so the rows and the counts of the tabs can never disagree about what a filter means.
 */
function shopOrderConditions(filters: ShopOrderTableFilters) {
  const conditions = ['so.shop_id = ?', 'so.acceptance_due_at IS NOT NULL']
  const bindings: (string | Date)[] = [filters.shopId]
  const add = (condition: string, value: string | Date) => {
    conditions.push(condition)
    bindings.push(value)
  }
  if (filters.search) {
    const search = orderSearchSql(filters.search)
    conditions.push(search.sql)
    bindings.push(...search.bindings)
  }
  if (filters.createdFrom) add('so.created_at >= ?', filters.createdFrom)
  if (filters.createdBefore) add('so.created_at < ?', filters.createdBefore)
  if (filters.late !== undefined) add(filters.late ? LATE_SQL : NOT_LATE_SQL, filters.now)
  if (filters.parcel) conditions.push(PARCEL_SQL[filters.parcel])
  if (filters.codMissing) conditions.push(COD_MISSING_SQL)
  if (filters.sold) conditions.push(SOLD_SQL)
  if (filters.channel === 'unknown') conditions.push(channelSql('IS NULL'))
  else if (filters.channel) add(channelSql('= ?'), filters.channel)
  return { sql: conditions.join(' AND '), bindings }
}

export async function shopOrderList(
  filters: ShopOrderListFilters,
  options: ReadOptions = {}
): Promise<{ items: ShopOrderListItem[]; previous: ListEnd | null; next: ListEnd | null }> {
  const client = options.client ?? db
  const page = await readListPage(filters.limit, filters.seek, (seek, limit) =>
    shopOrderRows(client, filters, seek, limit)
  )
  return {
    items: await shopOrderItems(client, page.rows),
    previous: page.previous,
    next: page.next,
  }
}

type ShopOrderRow = {
  id: string
  number: string
  status: ShopOrderStatus
  acceptance_due_at: Date
  total_minor: string | number
  order_number: string
  placed_at: Date
  late: boolean
  sort_key: string
} & RecipientMaskRow

async function shopOrderRows(
  client: Reader,
  filters: ShopOrderListFilters,
  seek: ListSeek | null,
  limit: number
): Promise<ShopOrderRow[]> {
  const conditions = shopOrderConditions(filters)
  const query = client
    .from('shop_orders as so')
    .join('orders as o', 'o.id', 'so.order_id')
    .whereRaw(conditions.sql, conditions.bindings)
    .select(
      'so.id',
      'so.number',
      'so.status',
      'so.acceptance_due_at',
      'so.total_minor',
      'o.number as order_number',
      'o.placed_at'
    )
    .select(db.raw(LATE_COLUMN_SQL, [filters.now]))
    .select(db.raw(RECIPIENT_MASK_SQL))
  if (filters.status) query.where('so.status', filters.status)
  return inListOrder(query, SHOP_ORDER_SORTED[filters.sort], seek, limit)
}

// Each row with what other tables hold for it: the live shipment, the payment, the units and the
// first line with its photo.
async function shopOrderItems(
  client: Reader,
  page: readonly ShopOrderRow[]
): Promise<ShopOrderListItem[]> {
  const ids = page.map((row) => row.id)

  const shipments: { shop_order_id: string; status: string }[] =
    ids.length === 0
      ? []
      : await client
          .from('shipments')
          .whereIn('shop_order_id', ids)
          .whereNot('status', 'cancelled')
          .orderBy('created_at', 'asc')
          .orderBy('id', 'asc')
          .select('shop_order_id', 'status')
  // Ascending, so a later row replaces an earlier one: the newest live shipment is the one shown.
  const shipmentStatus = new Map(shipments.map((row) => [row.shop_order_id, row.status]))
  const payments: {
    shop_order_id: string
    method: string
    status: string
    amount_minor: string | number
  }[] =
    ids.length === 0
      ? []
      : await client
          .from('payments')
          .whereIn('shop_order_id', ids)
          .where('method', 'cod')
          .select('shop_order_id', 'method', 'status', 'amount_minor')
  const goods = await shopOrderGoods(client, ids)

  return page.map((row) => {
    const payment = payments.find((entry) => entry.shop_order_id === row.id)
    if (!payment) throw new InvariantViolation(`shop order ${row.number} has no payment`)
    const items = goods.get(row.id)
    if (!items) throw new InvariantViolation(`shop order ${row.number} has no line`)
    return {
      number: row.number,
      orderNumber: row.order_number,
      status: row.status,
      placedAt: row.placed_at,
      acceptanceDueAt: row.acceptance_due_at,
      late: row.late,
      itemCount: items.itemCount,
      leadItem: items.leadItem,
      totalMinor: Number(row.total_minor),
      payment: {
        method: payment.method,
        status: payment.status,
        amountMinor: Number(payment.amount_minor),
      },
      shipmentStatus: shipmentStatus.get(row.id) ?? null,
      recipient: recipientMaskSource(row),
    }
  })
}

/*
 * The numbers on the tabs of the orders table (`meta.status_counts` of `listShopOrders`, 06
 * §6.2; 08 §7.2): how many shop orders each status holds under the other filters, and all of
 * them together. The status the seller is looking at is left out, so the tabs keep their numbers
 * while the seller moves between them. Each status is counted on its own and stops after `upTo`,
 * so a shop with years of orders costs a bounded read.
 */
export const SHOP_ORDER_TABS = [
  'awaiting_acceptance',
  'accepted',
  'completed',
  'cancelled',
  'rejected',
] as const satisfies readonly ShopOrderStatus[]
export type ShopOrderCounts = TabCounts<(typeof SHOP_ORDER_TABS)[number]>

export async function shopOrderCounts(
  filters: ShopOrderTableFilters,
  options: ReadOptions & { upTo?: number } = {}
): Promise<ShopOrderCounts> {
  const client = options.client ?? db
  const conditions = shopOrderConditions(filters)
  const upTo = options.upTo ?? COUNTED_UP_TO
  const countOf = (status: (typeof SHOP_ORDER_TABS)[number]) => {
    const capped = client
      .from('shop_orders as so')
      .whereRaw(conditions.sql, conditions.bindings)
      .where('so.status', status)
      .select(db.raw('1'))
      .limit(upTo + 1)
      .as('capped')
    return client.query().from(capped).count('*').as(status)
  }
  // One statement, so every tab counts the same moment.
  const row: Record<(typeof SHOP_ORDER_TABS)[number], string> = await client
    .query()
    .select(...SHOP_ORDER_TABS.map(countOf))
    .firstOrFail()
  return tabCounts(SHOP_ORDER_TABS, (status) => Number(row[status]), { upTo })
}

/*
 * One shop order of the resolved shop (`getShopOrder`, `/seller/{shopSlug}/orders/
 * {shopOrderNumber}`; 06 §13.5; 02 J-12 step 3; 01 FR-ORD-008; R1-S part 6a), found by
 * its number with the shop's ID and `acceptance_due_at IS NOT NULL` in the query
 * (04a §11.2 `shop_orders_number_key`; 07 §5.2 rule 0), so another shop's number, an
 * unknown one and one that never reached `awaiting_acceptance` are the same null
 * (T-SEC-001). The caller upper-cases the number.
 *
 * - The shop order: its number and its order's, status, placement time, deadline,
 *   the promise, `enteredAwaitingAcceptanceAt` (`placed_at` for COD, null for a
 *   gateway order until R1.1 reads its capture) and `hasDeliveredShipment` for the
 *   late rule (`DELIVERED_SQL`, the list's own shipment test, so the detail's flag is
 *   the list's), the times it became terminal (for the contact window,
 *   `contact_window.ts`), the shipping fee and the total as placed, the order's note
 *   to the shop (`orders.customer_note`, which the transformer sends under the
 *   recipient's rule, 07 §5.2), the order's verification status, method and time (04a
 *   §11.1, OD-57) and whether it is a guest order the shop confirms by phone (R1-S part
 *   6b-ii).
 * - Its lines: the title, label and SKU snapshots, the photo kept with the line, quantity,
 *   rejected quantity, unit price and line total.
 * - Its live shipment (the newest that is not `cancelled`; R1 has one, A-28): its
 *   status, courier, tracking number and link, attempt count, and shipped and
 *   delivered times. Its COD payment: method, status and the amount the courier
 *   collects (`amount_minor`, which only an item rejection lowers, 04a §12.1).
 * - The timeline: the `order_events` of this shop order (`shop_order_id`, through
 *   `order_events_shop_order_idx`, 04a §11.4) whose visibility is `shop` or
 *   `customer`, oldest first, each its type, its time and the kind of its actor; never an
 *   order-level row (`shop_order_id` null), an `internal` one, the `data` or who the actor is.
 * - The address snapshot as ciphertext and clear members: the recipient's name,
 *   phone, area and landmark sealed, which only the seller's order transformer
 *   opens, and only inside the window (07 §5.5); the phone's last four digits, the
 *   ward and the English names of the province, district and local level (the code
 *   standing in for a name the snapshot does not have).
 *
 * Nothing else is read: no ID leaves this function, no `customer_user_id`, no
 * email, no commission and nothing of the order's other shop orders (07 §5.2 rule
 * 3). In R1-S every shop order has its COD payment, so one without is a fault.
 */
export type SellerShopOrderAddress = {
  recipientNameEnc: string | null
  recipientPhoneEnc: string | null
  recipientPhoneLast4: string | null
  province: string
  district: string
  localLevel: string
  wardNo: number
  areaToleEnc: string | null
  streetLandmarkEnc: string | null
  /** The delivery location pin, encrypted; null without one (04a §11.1). */
  locationPinEnc: string | null
}

export type SellerShopOrderItem = {
  // The line's ID, which the return to origin names (`items[].order_item_id`, R1-S part 6d-ii).
  id: string
  title: string
  // The snapshot's label; an empty string for a default variant (04a §11.3).
  variantLabel: string
  sku: string
  quantity: number
  rejectedQuantity: number
  // The units of this line the live shipment carries (`shipment_items`, written when it was
  // booked or shipped); null while it lists none yet (R1-S part 6d-ii).
  shippedQuantity: number | null
  unitPriceMinor: number
  lineTotalMinor: number
  photo: LinePhoto
}

/*
 * The seller's view of the live shipment (R1-S parts 6a and 6c-ii): what tracking shows,
 * the attempt count, the reference the courier was sent (`merchantReference`), when the
 * seller asked to cancel a booking, and, while a booking is `booking_failed`, why: the newest
 * `book` attempt's normalised code and the fields it named when the courier refused it, else
 * a null code (staff failed an unknown outcome), never the courier's message (04a §9.13,
 * AC-J12-20).
 */
export type SellerShipment = TrackedShipment & {
  // A cancellation waits and the parcel is on the shop's own account, so the shop records it.
  cancellationRecordable: boolean
  attemptCount: number
  merchantReference: string | null
  cancelRequestedAt: Date | null
  bookingFailure: { code: string | null; fields: string[] } | null
}

export type SellerShopOrder = {
  number: string
  orderNumber: string
  status: ShopOrderStatus
  placedAt: Date
  acceptanceDueAt: Date
  estMinDays: number
  estMaxDays: number
  enteredAwaitingAcceptanceAt: Date | null
  // Whether any shipment of the shop order is `delivered`: `LATE_SQL`'s shipment test.
  hasDeliveredShipment: boolean
  completedAt: Date | null
  cancelledAt: Date | null
  rejectedAt: Date | null
  shippingFeeMinor: number
  totalMinor: number
  customerNote: string | null
  verificationStatus: OrderVerificationStatus
  verificationMethod: OrderVerificationMethod | null
  verifiedAt: Date | null
  // A guest order (no `customer_user_id`), which the shop confirms by phone before
  // booking (01 FR-ORD-009; R1-S part 6b-ii). The flag, never the user ID, leaves here.
  phoneConfirmationRequired: boolean
  items: SellerShopOrderItem[]
  shipment: SellerShipment | null
  payment: CustomerOrderPayment
  events: { type: string; at: Date; actorType: OrderEventActorType }[]
  address: SellerShopOrderAddress
}

export async function sellerShopOrderView(
  shopId: string,
  number: string,
  options: ReadOptions = {}
): Promise<SellerShopOrder | null> {
  const client = options.client ?? db
  const row: {
    id: string
    number: string
    status: ShopOrderStatus
    acceptance_due_at: Date
    est_min_days_snapshot: number
    est_max_days_snapshot: number
    completed_at: Date | null
    cancelled_at: Date | null
    rejected_at: Date | null
    shipping_fee_minor: string | number
    total_minor: string | number
    order_number: string
    placed_at: Date
    payment_method: string
    customer_note: string | null
    verification_status: OrderVerificationStatus
    verification_method: OrderVerificationMethod | null
    verified_at: Date | null
    phone_confirmation_required: boolean
    has_delivered_shipment: boolean
    recipient_name_enc: string | null
    recipient_phone_enc: string | null
    recipient_phone_last4: string | null
    province: string
    district: string
    local_level: string
    ward_no: number
    area_tole_enc: string | null
    street_landmark_enc: string | null
    location_pin_enc: string | null
  } | null = await client
    .from('shop_orders as so')
    .join('orders as o', 'o.id', 'so.order_id')
    .where('so.shop_id', shopId)
    .where('so.number', number)
    .whereNotNull('so.acceptance_due_at')
    .select(
      'so.id',
      'so.number',
      'so.status',
      'so.acceptance_due_at',
      'so.est_min_days_snapshot',
      'so.est_max_days_snapshot',
      'so.completed_at',
      'so.cancelled_at',
      'so.rejected_at',
      'so.shipping_fee_minor',
      'so.total_minor',
      'o.number as order_number',
      'o.placed_at',
      'o.payment_method',
      'o.customer_note',
      'o.verification_status',
      'o.verification_method',
      'o.verified_at'
    )
    .select(db.raw('(o.customer_user_id IS NULL) AS phone_confirmation_required'))
    .select(db.raw(DELIVERED_COLUMN_SQL))
    .select(
      db.raw(`o.shipping_address ->> 'recipient_name_enc' AS recipient_name_enc,
        o.shipping_address ->> 'recipient_phone_enc' AS recipient_phone_enc,
        o.shipping_address ->> 'recipient_phone_last4' AS recipient_phone_last4,
        coalesce(o.shipping_address ->> 'province_name_en', o.shipping_address ->> 'province_code') AS province,
        coalesce(o.shipping_address ->> 'district_name_en', o.shipping_address ->> 'district_code') AS district,
        coalesce(o.shipping_address ->> 'local_level_name_en', o.shipping_address ->> 'local_level_code') AS local_level,
        (o.shipping_address ->> 'ward_no')::int AS ward_no,
        o.shipping_address ->> 'area_tole_enc' AS area_tole_enc,
        o.shipping_address ->> 'street_landmark_enc' AS street_landmark_enc,
        o.shipping_address ->> 'location_pin_enc' AS location_pin_enc`)
    )
    .first()
  if (!row) return null

  const items: {
    id: string
    product_title_snapshot: string
    variant_label_snapshot: string
    sku_snapshot: string
    quantity: number
    rejected_quantity: number
    unit_price_minor: string | number
    line_total_minor: string | number
    variant_id: string
    image_url_snapshot: string | null
  }[] = await client
    .from('order_items')
    .where('shop_order_id', row.id)
    .orderBy('created_at', 'asc')
    .orderBy('id', 'asc')
    .select(
      'id',
      'product_title_snapshot',
      'variant_label_snapshot',
      'sku_snapshot',
      'quantity',
      'rejected_quantity',
      'unit_price_minor',
      'line_total_minor',
      'variant_id',
      'image_url_snapshot'
    )
  const photos = await photosOf(client, items)
  const shipment: {
    id: string
    status: string
    courier_name: string | null
    tracking_number: string | null
    tracking_url: string | null
    attempt_count: number
    shipped_at: Date | null
    delivered_at: Date | null
    merchant_reference: string | null
    cancel_requested_at: Date | null
    cancel_requested_by: string | null
    logistics_account_id: string | null
  } | null = await client
    .from('shipments')
    .where('shop_order_id', row.id)
    .whereNot('status', 'cancelled')
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .select(
      'id',
      'status',
      'courier_name',
      'tracking_number',
      'tracking_url',
      'attempt_count',
      'shipped_at',
      'delivered_at',
      'merchant_reference',
      'cancel_requested_at',
      'cancel_requested_by',
      'logistics_account_id'
    )
    .first()
  const cancellationRecordable =
    shipment?.status === 'booked' &&
    !!shipment.cancel_requested_at &&
    (await isShopOwnAccount(shipment.logistics_account_id!, shopId, client))
  // Why the booking failed, while it is `booking_failed` (AC-J12-20): the newest `book`
  // attempt's reason, when the courier refused it; staff may have failed an unknown outcome.
  const lastAttempt: {
    outcome: string
    error_code: string | null
    error_fields: string | null
  } | null =
    shipment?.status === 'booking_failed'
      ? await client
          .from('shipment_booking_attempts')
          .where({ shipment_id: shipment.id, kind: 'book' })
          .orderBy('attempt_no', 'desc')
          .select('outcome', 'error_code', 'error_fields')
          .first()
      : null
  const refusal = lastAttempt?.outcome === 'refused' ? lastAttempt : null
  const shipped: { order_item_id: string; quantity: number }[] = shipment
    ? await client
        .from('shipment_items')
        .where('shipment_id', shipment.id)
        .select('order_item_id', 'quantity')
    : []
  const shippedOf = new Map(shipped.map((line) => [line.order_item_id, Number(line.quantity)]))
  const payment: { method: string; status: string; amount_minor: string | number } | null =
    await client
      .from('payments')
      .where('shop_order_id', row.id)
      .where('method', 'cod')
      .select('method', 'status', 'amount_minor')
      .first()
  if (!payment) throw new InvariantViolation(`shop order ${row.number} has no payment`)
  const events: { type: string; created_at: Date; actor_type: OrderEventActorType }[] = await client
    .from('order_events')
    .where('shop_order_id', row.id)
    .whereIn('visibility', ['shop', 'customer'])
    .orderBy('created_at', 'asc')
    .orderBy('id', 'asc')
    .select('type', 'created_at', 'actor_type')

  return {
    number: row.number,
    orderNumber: row.order_number,
    status: row.status,
    placedAt: row.placed_at,
    acceptanceDueAt: row.acceptance_due_at,
    estMinDays: row.est_min_days_snapshot,
    estMaxDays: row.est_max_days_snapshot,
    enteredAwaitingAcceptanceAt: row.payment_method === 'cod' ? row.placed_at : null,
    hasDeliveredShipment: row.has_delivered_shipment,
    completedAt: row.completed_at,
    cancelledAt: row.cancelled_at,
    rejectedAt: row.rejected_at,
    shippingFeeMinor: Number(row.shipping_fee_minor),
    totalMinor: Number(row.total_minor),
    customerNote: row.customer_note,
    verificationStatus: row.verification_status,
    verificationMethod: row.verification_method,
    verifiedAt: row.verified_at,
    phoneConfirmationRequired: row.phone_confirmation_required,
    items: items.map((item, index) => ({
      id: item.id,
      title: item.product_title_snapshot,
      variantLabel: item.variant_label_snapshot,
      sku: item.sku_snapshot,
      quantity: item.quantity,
      rejectedQuantity: item.rejected_quantity,
      shippedQuantity: shipped.length === 0 ? null : (shippedOf.get(item.id) ?? 0),
      unitPriceMinor: Number(item.unit_price_minor),
      lineTotalMinor: Number(item.line_total_minor),
      photo: photos[index],
    })),
    shipment: shipment
      ? {
          status: shipment.status,
          courierName: shipment.courier_name,
          trackingNumber: shipment.tracking_number,
          trackingUrl: shipment.tracking_url,
          shippedAt: shipment.shipped_at,
          deliveredAt: shipment.delivered_at,
          attemptCount: Number(shipment.attempt_count),
          merchantReference: shipment.merchant_reference,
          cancelRequestedAt: shipment.cancel_requested_at,
          cancelRequestedBy: shipment.cancel_requested_by,
          cancellationRecordable,
          bookingFailure:
            shipment.status === 'booking_failed'
              ? {
                  code: refusal?.error_code ?? null,
                  fields: (refusal?.error_fields ?? '')
                    .split(',')
                    .map((field) => field.trim())
                    .filter((field) => field !== ''),
                }
              : null,
        }
      : null,
    payment: {
      method: payment.method,
      status: payment.status,
      amountMinor: Number(payment.amount_minor),
    },
    events: events.map((event) => ({
      type: event.type,
      at: event.created_at,
      actorType: event.actor_type,
    })),
    address: {
      recipientNameEnc: row.recipient_name_enc,
      recipientPhoneEnc: row.recipient_phone_enc,
      recipientPhoneLast4: row.recipient_phone_last4,
      province: row.province,
      district: row.district,
      localLevel: row.local_level,
      wardNo: Number(row.ward_no),
      areaToleEnc: row.area_tole_enc,
      streetLandmarkEnc: row.street_landmark_enc,
      locationPinEnc: row.location_pin_enc,
    },
  }
}

/*
 * What `acceptShopOrder`, `rejectShopOrder` and `recordPhoneConfirmation` answer
 * (docs/06 §13.5; R1-S parts 6b-i and 6b-ii), read in the action's transaction after
 * the change: the shop order's number and its order's, status, the times it was
 * accepted or rejected, the rejection's reason code, the COD payment's method and
 * status, the live shipment's status and the order's verification (its status, method
 * and time; never the staff notes, 01 AC-FR-ORD-009-4).
 * The answer is stored with the idempotency key and replayed (06 §7.5), so it holds
 * nothing personal: no recipient, no note, no email and no ID. It is a few members of
 * what `getShopOrder` answers, which the page then reads again.
 */
export type ShopOrderOutcome = {
  number: string
  orderNumber: string
  status: ShopOrderStatus
  acceptedAt: Date | null
  rejectedAt: Date | null
  rejectionReason: string | null
  payment: { method: string; status: string }
  shipmentStatus: string | null
  verification: {
    status: OrderVerificationStatus
    method: OrderVerificationMethod | null
    verifiedAt: Date | null
  }
}

export async function shopOrderOutcome(
  shopOrderId: string,
  options: ReadOptions = {}
): Promise<ShopOrderOutcome> {
  const client = options.client ?? db
  const row: {
    number: string
    order_number: string
    status: ShopOrderStatus
    accepted_at: Date | null
    rejected_at: Date | null
    rejection_reason: string | null
    verification_status: OrderVerificationStatus
    verification_method: OrderVerificationMethod | null
    verified_at: Date | null
  } | null = await client
    .from('shop_orders as so')
    .join('orders as o', 'o.id', 'so.order_id')
    .where('so.id', shopOrderId)
    .select('so.number', 'so.status', 'so.accepted_at', 'so.rejected_at', 'so.rejection_reason')
    .select('o.number as order_number', 'o.verification_status', 'o.verification_method')
    .select('o.verified_at')
    .first()
  if (!row) throw new InvariantViolation(`shop order ${shopOrderId} is gone`)
  const payment: { method: string; status: string } | null = await client
    .from('payments')
    .where({ shop_order_id: shopOrderId, method: 'cod' })
    .select('method', 'status')
    .first()
  if (!payment) throw new InvariantViolation(`shop order ${row.number} has no payment`)
  const shipment: { status: string } | null = await client
    .from('shipments')
    .where('shop_order_id', shopOrderId)
    .whereNot('status', 'cancelled')
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .select('status')
    .first()
  return {
    number: row.number,
    orderNumber: row.order_number,
    status: row.status,
    acceptedAt: row.accepted_at,
    rejectedAt: row.rejected_at,
    rejectionReason: row.rejection_reason,
    payment,
    shipmentStatus: shipment?.status ?? null,
    verification: {
      status: row.verification_status,
      method: row.verification_method,
      verifiedAt: row.verified_at,
    },
  }
}

/*
 * The customer a shop order's email goes to (`shop_order.accepted`, `shop_order.rejected`;
 * 01 AC-FR-NOT-002-1; R1-S part 6b-i): the shop order, its order and the order's own
 * email snapshot (the account's at placement, or the one a guest gave; null for a guest
 * who gave none, and once the retention redaction has cleared it). It is the address
 * the order-placed email used, so a customer who changed their account email since is
 * still written to at the address they ordered with.
 */
export type ShopOrderCustomer = {
  shopOrderId: string
  orderId: string
  customerUserId: string | null
  email: string | null
}

export async function shopOrderCustomer(
  shopOrderId: string,
  options: ReadOptions = {}
): Promise<ShopOrderCustomer | null> {
  const client = options.client ?? db
  const row: {
    id: string
    order_id: string
    customer_user_id: string | null
    customer_email_snapshot: string | null
  } | null = await client
    .from('shop_orders as so')
    .join('orders as o', 'o.id', 'so.order_id')
    .where('so.id', shopOrderId)
    .select('so.id', 'so.order_id', 'o.customer_user_id', 'o.customer_email_snapshot')
    .first()
  return row
    ? {
        shopOrderId: row.id,
        orderId: row.order_id,
        customerUserId: row.customer_user_id,
        email: row.customer_email_snapshot,
      }
    : null
}

/*
 * A shop order of the buyer's own order in this shop that the shop can see, or null (docs/06
 * §13.8 `startConversation`; chat part C2, guests C3). The buyer is the signed-in customer, whose
 * order has their `customer_user_id`, or a guest browser, whose order has none
 * (`customer_user_id IS NULL`) and whose number the browser's session lists
 * (`guestOrderNumbers`: the numbers it placed and those it looked up, 07 §3.2). The shop order is
 * the shop's, and its `acceptance_due_at` is set, which is the moment the shop may see it (docs/07
 * §5.2 rule 0). Another buyer's shop order, an account's order to a guest, another shop's, one the
 * shop cannot see yet and an unknown number all answer null alike, so a chat about an order never
 * shows a shop an order it has no right to (T-SEC-006). The shop order's number is matched as
 * stored, in upper case, and the parent order's number the same way.
 */
export async function customerShopOrderRef(
  buyer: { userId: string } | { guestOrderNumbers: readonly string[] },
  shopId: string,
  shopOrderNumber: string
): Promise<{ shopOrderId: string } | null> {
  const query = db
    .from('shop_orders as so')
    .join('orders as o', 'o.id', 'so.order_id')
    .where('so.shop_id', shopId)
    .where('so.number', shopOrderNumber)
    .whereNotNull('so.acceptance_due_at')
  if ('userId' in buyer) {
    query.where('o.customer_user_id', buyer.userId)
  } else {
    if (buyer.guestOrderNumbers.length === 0) return null
    query.whereNull('o.customer_user_id').whereIn('o.number', [...buyer.guestOrderNumbers])
  }
  const row = await query.select('so.id').first()
  return row ? { shopOrderId: row.id as string } : null
}

// An order card's reference as chat answers it, with the parent order's account (null for a guest's).
export type ChatOrderCard = {
  orderNumber: string
  shopOrderNumber: string
  customerUserId: string | null
}

/*
 * What an order card of chat shows (docs/06 §13.8 "Item cards"; 04a §14.5): for each shop order
 * ID, its own number and its parent order's, since the customer's page is the order's, not the
 * package's (`/account/orders/{orderNumber}`, or `/track/{orderNumber}` for a guest's order), the
 * shop's is the shop order's, and the parent order's `customer_user_id`, which says whose page it
 * is (null for a guest's order, whose card links only a browser that may open it). The card holds
 * only the reference, and `conversation_messages_shop_order_fkey` keeps the shop order in the
 * conversation's shop, so this read adds no scope of its own. One query for all the cards of a
 * page. No amount, address or name is read. `client` reads inside the caller's transaction, as
 * the reply emails' jobs do (docs/09 §3.9).
 */
export async function chatOrderCards(
  shopOrderIds: readonly string[],
  options: { client?: QueryClientContract } = {}
): Promise<Map<string, ChatOrderCard>> {
  const cards = new Map<string, ChatOrderCard>()
  if (shopOrderIds.length === 0) return cards
  const client: QueryClientContract = options.client ?? db.connection()
  const rows: {
    id: string
    order_number: string
    shop_order_number: string
    customer_user_id: string | null
  }[] = await client
    .from('shop_orders as so')
    .join('orders as o', 'o.id', 'so.order_id')
    .whereIn('so.id', [...shopOrderIds])
    .select(
      'so.id',
      'o.number as order_number',
      'so.number as shop_order_number',
      'o.customer_user_id'
    )
  for (const row of rows) {
    cards.set(row.id, {
      orderNumber: row.order_number,
      shopOrderNumber: row.shop_order_number,
      customerUserId: row.customer_user_id,
    })
  }
  return cards
}

/*
 * What the customer's "accepted" and "rejected" emails print (R1-S part 6b-i): the
 * shop order as the order-placed email lists it (`ShopOrderEmail`: its number, shop
 * name, total and lines, and the delivery district), the order's number and
 * placement time (the tracking link is built from them, as for the order-placed
 * email), whether the order is an account's, and the rejection's reason code. The
 * seller's own rejection note is not read: it is for the record, not for the customer.
 * No recipient name, phone or street.
 */
export type ShopOrderCustomerEmail = {
  shopOrder: ShopOrderEmail
  status: ShopOrderStatus
  rejectionReason: string | null
  // The cancellation's reason (R1-S part 6d-iii: the return to origin's `undeliverable`).
  cancelReason: string | null
  // The cash paid at the door, while the COD payment is `collected`; else null (part 6d-iii).
  codCollectedMinor: number | null
  // The cash to pay at the door, while the COD payment awaits collection; else null (part 6d-iii).
  codDueMinor: number | null
  // `email` is the order's own snapshot, which `send_email` compares with the delivery row's hash.
  order: { number: string; placedAt: Date; customerUserId: string | null; email: string | null }
}

export async function shopOrderCustomerEmail(
  shopOrderId: string,
  options: ReadOptions = {}
): Promise<ShopOrderCustomerEmail | null> {
  const client = options.client ?? db
  const shopOrder = await shopOrderEmail(shopOrderId, options)
  if (!shopOrder) return null
  const row: {
    status: ShopOrderStatus
    rejection_reason: string | null
    cancel_reason: string | null
    order_number: string
    placed_at: Date
    customer_user_id: string | null
    customer_email_snapshot: string | null
  } | null = await client
    .from('shop_orders as so')
    .join('orders as o', 'o.id', 'so.order_id')
    .where('so.id', shopOrderId)
    .select('so.status', 'so.rejection_reason', 'so.cancel_reason')
    .select(
      'o.number as order_number',
      'o.placed_at',
      'o.customer_user_id',
      'o.customer_email_snapshot'
    )
    .first()
  if (!row) return null
  const cod: {
    status: string
    amount_minor: string | number
    captured_minor: string | number
  } | null = await client
    .from('payments')
    .where({ shop_order_id: shopOrderId, method: 'cod' })
    .select('status', 'amount_minor', 'captured_minor')
    .first()
  return {
    shopOrder,
    status: row.status,
    rejectionReason: row.rejection_reason,
    cancelReason: row.cancel_reason,
    codCollectedMinor: cod?.status === 'collected' ? Number(cod.captured_minor) : null,
    codDueMinor: cod?.status === 'awaiting_collection' ? Number(cod.amount_minor) : null,
    order: {
      number: row.order_number,
      placedAt: row.placed_at,
      customerUserId: row.customer_user_id,
      email: row.customer_email_snapshot,
    },
  }
}

/*
 * One rejection of some items, as the customer's email of it prints it (05 §8.7): the reason and the
 * units it took off, from the `shop_order.items_rejected` event's `data` (04a §11.4), each with its
 * line's title and label. Not the vendor's note, and no amount of its own: the email gives the cash
 * still to pay. Null when the event is gone or is another type.
 */
export type ItemsRejectionEmail = {
  shopOrderId: string
  reason: string
  lines: OrderEmailLine[]
}

export async function itemsRejectionEmail(
  orderEventId: string,
  options: ReadOptions = {}
): Promise<ItemsRejectionEmail | null> {
  const client = options.client ?? db
  const event: {
    shop_order_id: string
    reason: string
    items: { order_item_id: string; quantity: number }[]
  } | null = await client
    .from('order_events')
    .where({ id: orderEventId, type: 'shop_order.items_rejected' })
    .select('shop_order_id')
    .select(db.raw(`data ->> 'reason' AS reason`), db.raw(`data -> 'items' AS items`))
    .first()
  if (!event) return null
  const rows = await linesOf(client, 'shop_order_id', event.shop_order_id)
  const units = new Map(event.items.map((item) => [item.order_item_id, item.quantity]))
  return {
    shopOrderId: event.shop_order_id,
    reason: event.reason,
    lines: rows
      .filter((row) => units.has(row.id))
      .map((row) => ({ ...toLine(row), quantity: units.get(row.id)! })),
  }
}

/*
 * One step of a parcel's journey, as the customer's email of it prints it (R1-S part
 * 6d-iii): which step (`shipment_events.event`, and whether it was the tracking
 * correction), the failure's reason, and the parcel's courier, tracking and stored end of
 * the return window as they are when the email is sent. Null when the row is gone.
 */
export type ShipmentEventEmail = {
  shopOrderId: string
  event: string
  reasonCode: string | null
  trackingCorrected: boolean
  courierName: string | null
  trackingNumber: string | null
  trackingUrl: string | null
  returnWindowEndsAt: Date | null
}

export async function shipmentEventEmail(
  shipmentEventId: string,
  options: ReadOptions = {}
): Promise<ShipmentEventEmail | null> {
  const client = options.client ?? db
  const row: {
    shop_order_id: string
    event: string
    reason_code: string | null
    metadata: { tracking_corrected?: boolean } | null
    courier_name: string | null
    tracking_number: string | null
    tracking_url: string | null
    return_window_ends_at: Date | null
  } | null = await client
    .from('shipment_events as e')
    .join('shipments as s', 's.id', 'e.shipment_id')
    .where('e.id', shipmentEventId)
    .select('s.shop_order_id', 'e.event', 'e.reason_code', 'e.metadata')
    .select('s.courier_name', 's.tracking_number', 's.tracking_url', 's.return_window_ends_at')
    .first()
  if (!row) return null
  return {
    shopOrderId: row.shop_order_id,
    event: row.event,
    reasonCode: row.reason_code,
    trackingCorrected: row.metadata?.tracking_corrected === true,
    courierName: row.courier_name,
    trackingNumber: row.tracking_number,
    trackingUrl: row.tracking_url,
    returnWindowEndsAt: row.return_window_ends_at,
  }
}

/*
 * What `orders.cod_outcome_reminder` and its email read about a shop order (docs/05 §8.9;
 * R1-S part 6e-ii): the step of its COD outcome still missing (`missingCodStep`, null
 * once the shop recorded it, or the shop order ended), the cash due, and when the parcel
 * was delivered or the cash recorded, for the email. The live shipment is the one that is
 * not `cancelled` (04a §11.5). Null for a shop order that does not exist.
 */
export type CodOutcome = {
  shopOrderId: string
  shopId: string
  number: string
  missing: CodMissingStep | null
  codAmountMinor: number | null
  deliveredAt: Date | null
  collectedAt: Date | null
}

export async function codOutcomeOf(
  shopOrderId: string,
  options: ReadOptions = {}
): Promise<CodOutcome | null> {
  const client = options.client ?? db
  const row: {
    id: string
    shop_id: string
    number: string
    status: string
    shipment_status: string | null
    logistics_account_id: string | null
    delivered_at: Date | null
    cod_status: string | null
    amount_minor: string | number | null
    captured_at: Date | null
  } | null = await client
    .from('shop_orders as so')
    .leftJoin('shipments as s', (join) =>
      join.on('s.shop_order_id', 'so.id').andOnVal('s.status', '<>', 'cancelled')
    )
    .leftJoin('payments as p', (join) =>
      join.on('p.shop_order_id', 'so.id').andOnVal('p.method', '=', 'cod')
    )
    .where('so.id', shopOrderId)
    .select('so.id', 'so.shop_id', 'so.number', 'so.status')
    .select('s.status as shipment_status', 's.logistics_account_id', 's.delivered_at')
    .select('p.status as cod_status', 'p.amount_minor', 'p.captured_at')
    .first()
  if (!row) return null
  return {
    shopOrderId: row.id,
    shopId: row.shop_id,
    number: row.number,
    missing: missingCodStep({
      shopOrderStatus: row.status,
      shipmentStatus: row.shipment_status,
      codStatus: row.cod_status,
      courierPath: row.logistics_account_id !== null,
    }),
    codAmountMinor: row.amount_minor === null ? null : Number(row.amount_minor),
    deliveredAt: row.delivered_at,
    collectedAt: row.captured_at,
  }
}
