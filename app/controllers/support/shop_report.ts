import type { HttpContext } from '@adonisjs/core/http'
import { variantsOnSale } from '#modules/inventory/queries'
import {
  averageOrder,
  deliveryOutcomes,
  orderOutcomes,
  SALES_CHANNELS,
  saleLines,
  shopSales,
  sizeSales,
  type ReportSizeSales,
  type SaleLine,
  type SalesFilters,
} from '#modules/orders/queries'
import { csvText, type CsvCell } from '#shared/format/csv'
import { kathmanduClockOf, kathmanduDayOf } from '#shared/format/kathmandu'
import { minorToRupeesFixed } from '#shared/format/money'
import {
  defaultGroup,
  REPORT_GROUPS,
  REPORT_MAX_DAYS,
  reportRows,
  type ReportGroup,
} from '#shared/ui/sales_report'
import { money } from '#transformers/catalog/storefront_transformer'
import { closedQuery, dateFilter, invalidParameter, oneOf } from '#controllers/support/cursor'
import {
  chosenPeriod,
  dayJson,
  shopPeriodQuery,
  totalsJson,
  type ShopTodayQuery,
} from '#controllers/support/shop_today'

/*
 * The seller's sales report and its CSV (01 FR-SHOP-017; docs/08 §2.5 `/reports`; docs/12 §9,
 * workspace part V6a). The address holds what the first page's holds, `period` with `from` and `to`
 * and `channel`, and `by`, the length of a row. The default is this month, and a period may be a year
 * long. Every figure comes from the reads the first page uses, for the same window, so the two pages
 * and the file cannot disagree (AC-FR-SHOP-017-1).
 */
export type ShopReportQuery = ShopTodayQuery & { by: ReportGroup }

const PAGE_PARAMETERS = ['period', 'from', 'to', 'channel', 'by'] as const
const EXPORT_PARAMETERS = ['from', 'to', 'channel'] as const

export function shopReportQuery(ctx: HttpContext, now: Date): ShopReportQuery {
  closedQuery(ctx, PAGE_PARAMETERS)
  const by = oneOf(ctx, 'by', REPORT_GROUPS)
  const query = shopPeriodQuery(ctx, now, { period: 'this_month', maxDays: REPORT_MAX_DAYS })
  return { ...query, by: by ?? defaultGroup(query.period.span) }
}

export async function shopReport(shopId: string, query: ShopReportQuery, now: Date) {
  const { period, channel, by } = query
  const filters = { shopId, ...period.window, channel }
  const [sales, sizes, outcomes, deliveries] = await Promise.all([
    shopSales(filters, 'day'),
    sizeSales(filters),
    orderOutcomes(filters),
    deliveryOutcomes(filters),
  ])
  return {
    day: dayJson(query, now),
    by,
    totals: totalsJson(sales.totals),
    rows: reportRows(period.span, by, sales.buckets).map(({ from, to, partial, ...figures }) => ({
      from,
      to,
      partial,
      ...totalsJson({
        ...figures,
        averageOrderMinor: averageOrder(figures.netSalesMinor, figures.orders),
      }),
    })),
    products: await productsOf(shopId, sizes),
    outcomes: {
      placed: outcomes.placed,
      sold: outcomes.sold,
      cancelled: outcomes.cancelled,
      rejected: outcomes.rejected,
      units_gone: outcomes.unitsGone,
    },
    deliveries: { steps: deliveries.steps, delivered_at_first: deliveries.deliveredAtFirst },
    // A file longer than `exportShopSales` writes is said before the member asks for it.
    csv_too_long: tooLongForCsv(outcomes.lines),
  }
}

/*
 * The products that sold, the most units first, each with its sizes, under the names they have now:
 * the row leads to the stock as it is. What was ordered under an older name is in the CSV.
 */
async function productsOf(shopId: string, sold: ReportSizeSales[]) {
  const names = await variantsOnSale(
    shopId,
    sold.map((size) => size.variantId)
  )
  const products = Map.groupBy(sold, (size) => size.productId)
  return [...products]
    .map(([productId, sizes]) => ({
      product_id: productId,
      // Every line keeps its size (04a §11.3), so its name is always found.
      title: names.get(sizes[0].variantId)?.title ?? '',
      units: sizes.reduce((sum, size) => sum + size.units, 0),
      net_sales: money(
        sizes.reduce((sum, size) => sum + size.netSalesMinor, 0),
        'NPR'
      ),
      sizes: sizes.map((size) => {
        const name = names.get(size.variantId)
        return {
          variant_id: size.variantId,
          label: name?.label ?? '',
          sku: name?.sku ?? '',
          is_default: name?.isDefault ?? false,
          units: size.units,
          net_sales: money(size.netSalesMinor, 'NPR'),
        }
      }),
    }))
    .sort((a, b) => b.units - a.units || b.net_sales.amount_minor - a.net_sales.amount_minor)
}

// The file is made in memory, about 150 bytes a line, so it has an end.
export const EXPORT_MAX_LINES = 50_000
export const tooLongForCsv = (lines: number, most = EXPORT_MAX_LINES) => lines > most

// `exportShopSales` names its days itself: a file is of days, not of "this month".
export function salesExportQuery(ctx: HttpContext, now: Date) {
  closedQuery(ctx, EXPORT_PARAMETERS)
  const from = dateFilter(ctx, 'from')
  const to = dateFilter(ctx, 'to')
  const channel = oneOf(ctx, 'channel', SALES_CHANNELS)
  if (from === undefined) throw invalidParameter('from', 'Send the first day of the file.')
  if (to === undefined) throw invalidParameter('to', 'Send the last day of the file.')
  return { period: chosenPeriod({ from, to }, now, REPORT_MAX_DAYS), channel }
}

/*
 * The names of the columns are fixed, for whoever reads the file with a program. There is nothing of
 * the customer in it (07 §5.2 rule 3), and no row of totals, which a sum over the column would count
 * again.
 */
const COLUMNS = [
  'order_number',
  'placed_on',
  'placed_at',
  'channel',
  'product',
  'size',
  'sku',
  'unit_price_npr',
  'units_ordered',
  'units_gone',
  'units_sold',
  'discount_npr',
  'net_sales_npr',
] as const

const cellsOf = (line: SaleLine): CsvCell[] => [
  line.orderNumber,
  kathmanduDayOf(line.placedAt),
  kathmanduClockOf(line.placedAt),
  line.channel,
  line.product,
  line.size,
  line.sku,
  amount(line.unitPriceMinor),
  line.ordered,
  line.gone,
  line.ordered - line.gone,
  amount(line.discountMinor),
  amount(line.netSalesMinor),
]

// Never negative here, so the text of an amount never looks like a formula.
const amount = minorToRupeesFixed

export async function salesCsv(filters: SalesFilters, most = EXPORT_MAX_LINES) {
  const lines = await saleLines(filters, most + 1)
  if (tooLongForCsv(lines.length, most)) {
    throw invalidParameter('from', `Choose fewer days: a file has at most ${most} lines.`)
  }
  return csvText(COLUMNS, lines.map(cellsOf))
}
