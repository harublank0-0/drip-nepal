import { formatNPR } from '#shared/format/money'

/*
 * The checkout quote and the pure rules behind it (docs/06 §13.4, §14.4
 * `quoteCheckout`; 05 §3.3, §4.1; 01 FR-CHK-001, FR-CHK-007; 02 AC-J05-08,
 * AC-J05-09; 00 A-60; R1-S part 4e). No I/O: `actions/quote_checkout.ts` reads
 * the cart, the delivery fees, the settings and the open COD orders and hands
 * them to `buildQuote`. Money is integer paisa (ADR-0007), so the sums are
 * exact.
 *
 * - A group is one shop's lines in cart order. A line that is `out_of_stock`
 *   or `unavailable` stays in its group but is already left out of the group's
 *   `itemsSubtotalMinor`, as the cart leaves it out (`cart_view.ts`).
 * - Line problems: one for each notice of a line that blocks checkout until
 *   the customer changes the line (06 "Cart notices": `price_changed`,
 *   `insufficient_stock`, `out_of_stock`, `unavailable`), `field`
 *   `shops.N.lines.M`, `code` the notice kind. `merge_capped` and
 *   `quantity_capped` are information only and are no problem. A line with a
 *   price change and a stock notice gets both, the price first.
 * - Delivery: a group whose shop delivers has the fee and the estimate and
 *   `total` is its subtotal plus the fee; one that does not (an uncovered
 *   district, or no rate for the zone) has `null` for all three and a
 *   `delivery_not_available` problem on `shops.N` naming the shop and the
 *   district. A group with no buyable line (every line `out_of_stock` or
 *   `unavailable`, so nothing in it is counted) is not priced at all: the same
 *   three `null`s and no delivery problem, its line problems being the reason,
 *   and the action does not ask the courier for it. `grandTotalMinor` sums the
 *   `total`s of the groups that deliver, so such a group adds nothing to it or
 *   to the COD value check.
 * - Payment: R1 offers COD only (`esewa` and `khalti` are R1.1). COD is
 *   unavailable, with a `cod_limit_exceeded` problem on `payment_method` for
 *   each reason that holds, when the grand total is above the order cap
 *   (exactly the cap is accepted, one paisa more is not, AC-J05-09) or when
 *   the open COD orders reach the limit (AC-FR-CHK-007-2, A-60).
 * - `problems` run: the line problems in cart order, then the delivery
 *   problems in group order, then the payment problems.
 */
export const QUOTE_PAYMENT_METHODS = ['cod'] as const
export type QuotePaymentMethod = (typeof QUOTE_PAYMENT_METHODS)[number]

// An item of `problems[]`: the `errors[]` item shape of docs/06 §5.1.
export type QuoteProblem = { field: string; code: string; message: string }

// The cart notices that block checkout; the others are information only.
export const BLOCKING_NOTICE_KINDS = [
  'price_changed',
  'insufficient_stock',
  'out_of_stock',
  'unavailable',
] as const
export type BlockingNoticeKind = (typeof BLOCKING_NOTICE_KINDS)[number]

export const isBlockingNotice = (kind: string): kind is BlockingNoticeKind =>
  (BLOCKING_NOTICE_KINDS as readonly string[]).includes(kind)

export type QuoteNotice = { kind: BlockingNoticeKind; available: number | null }

export type QuoteLine = {
  cartItemId: string
  title: string
  variantLabel: string
  quantity: number
  unitPriceMinor: number
  lineTotalMinor: number
  // The blocking notices of this line, in the cart's order.
  notices: QuoteNotice[]
}

// What delivery gives a group that has it.
export type GroupDelivery = {
  shippingFeeMinor: number
  estimateDays: { min: number; max: number }
}

export type QuoteGroupInput = {
  shop: { slug: string; name: string }
  lines: QuoteLine[]
  itemsSubtotalMinor: number
  // Null when the shop does not deliver to the address district, and for a group with no buyable line.
  delivery: GroupDelivery | null
}

export type QuoteGroup = QuoteGroupInput & { totalMinor: number | null }

export type CheckoutQuote = {
  cartVersion: number
  paymentMethods: { method: QuotePaymentMethod; available: boolean }[]
  shops: QuoteGroup[]
  grandTotalMinor: number
  problems: QuoteProblem[]
}

/*
 * The variant's option values as one label, "Colour: Black / Size: M", in the
 * order the cart shows them (colour first, then the product's axes); "" for a
 * product with no options.
 */
export function variantLabel(options: readonly { name: string; label: string }[]): string {
  return options.map((option) => `${option.name}: ${option.label}`).join(' / ')
}

// What a line is called in a message: its title and, when it has one, its variant.
const lineName = (line: QuoteLine) =>
  line.variantLabel === '' ? line.title : `${line.title}, ${line.variantLabel}`

function lineMessage(line: QuoteLine, notice: QuoteNotice): string {
  const name = lineName(line)
  switch (notice.kind) {
    case 'price_changed':
      return `The price of ${name} has changed. Check the new price.`
    case 'insufficient_stock':
      return `Only ${notice.available ?? 0} of ${name} left. Lower the quantity.`
    case 'out_of_stock':
      return `${name} is sold out.`
    case 'unavailable':
      return `${name} is no longer available.`
  }
}

// The blocking notices of every line, as problems on `shops.N.lines.M`.
export function lineProblems(groups: readonly QuoteGroupInput[]): QuoteProblem[] {
  return groups.flatMap((group, shopIndex) =>
    group.lines.flatMap((line, lineIndex) =>
      line.notices.map((notice) => ({
        field: `shops.${shopIndex}.lines.${lineIndex}`,
        code: notice.kind,
        message: lineMessage(line, notice),
      }))
    )
  )
}

// A line the customer cannot buy now: sold out, or no longer offered. The cart leaves it out of every subtotal.
const isUnbuyable = (line: QuoteLine) =>
  line.notices.some((notice) => notice.kind === 'out_of_stock' || notice.kind === 'unavailable')

// Whether anything in a group can be bought; a group where nothing can is not priced for delivery.
export const hasBuyableLine = (lines: readonly QuoteLine[]) =>
  lines.some((line) => !isUnbuyable(line))

/*
 * A problem for each group that does not deliver, naming its shop and the
 * district. A group with no buyable line has none: it was never asked, and its
 * line problems say why it cannot be bought.
 */
export function deliveryProblems(
  groups: readonly QuoteGroupInput[],
  districtName: string
): QuoteProblem[] {
  return groups.flatMap((group, shopIndex) =>
    group.delivery === null && hasBuyableLine(group.lines)
      ? [
          {
            field: `shops.${shopIndex}`,
            code: 'delivery_not_available',
            message: `${group.shop.name} does not deliver to ${districtName}.`,
          },
        ]
      : []
  )
}

// A group's `total`: its subtotal plus its fee, or null when it does not deliver.
export const groupTotalMinor = (group: QuoteGroupInput): number | null =>
  group.delivery === null ? null : group.itemsSubtotalMinor + group.delivery.shippingFeeMinor

// The sum of the `total`s of the groups that deliver.
export const grandTotalMinor = (groups: readonly QuoteGroupInput[]): number =>
  groups.reduce((sum, group) => sum + (groupTotalMinor(group) ?? 0), 0)

export type CodFacts = {
  grandTotalMinor: number
  // `cod_max_order_value_minor`
  maxOrderValueMinor: number
  // `cod_max_open_orders_per_customer`
  maxOpenOrders: number
  // The open COD orders of the account (a guest has none) and of the recipient phone.
  openOrdersOfAccount: number
  openOrdersOfPhone: number
}

/*
 * The reasons COD is unavailable, as `cod_limit_exceeded` problems on
 * `payment_method`; none means it is available. The value cap is exclusive of
 * its own amount, and either open-order count reaching the limit is enough.
 */
export function codProblems(facts: CodFacts): QuoteProblem[] {
  const problems: QuoteProblem[] = []
  if (facts.grandTotalMinor > facts.maxOrderValueMinor) {
    problems.push({
      field: 'payment_method',
      code: 'cod_limit_exceeded',
      message: `Cash on delivery is available up to ${formatNPR(facts.maxOrderValueMinor)}`,
    })
  }
  const open = Math.max(facts.openOrdersOfAccount, facts.openOrdersOfPhone)
  if (open >= facts.maxOpenOrders) {
    problems.push({
      field: 'payment_method',
      code: 'cod_limit_exceeded',
      // No count: a guest may type any phone number, and the count of another person's orders is theirs.
      message: OPEN_ORDERS_MESSAGE,
    })
  }
  return problems
}

// The open-order limit's message, the same whoever asks and however many orders are open.
export const OPEN_ORDERS_MESSAGE =
  'Cash on delivery is not available while earlier cash-on-delivery orders are still open'

export type QuoteFacts = {
  cartVersion: number
  groups: readonly QuoteGroupInput[]
  // The English name of the address district, for the delivery problems.
  districtName: string
  cod: Omit<CodFacts, 'grandTotalMinor'>
}

export function buildQuote(facts: QuoteFacts): CheckoutQuote {
  const grandTotal = grandTotalMinor(facts.groups)
  const payment = codProblems({ ...facts.cod, grandTotalMinor: grandTotal })
  return {
    cartVersion: facts.cartVersion,
    paymentMethods: [{ method: 'cod', available: payment.length === 0 }],
    shops: facts.groups.map((group) => ({ ...group, totalMinor: groupTotalMinor(group) })),
    grandTotalMinor: grandTotal,
    problems: [
      ...lineProblems(facts.groups),
      ...deliveryProblems(facts.groups, facts.districtName),
      ...payment,
    ],
  }
}
