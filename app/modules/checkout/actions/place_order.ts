import type { Logger } from '@adonisjs/core/logger'
import { DomainError } from '#exceptions/domain_error'
import { recordAudit, type AuditValue } from '#modules/audit/actions/record_audit'
import { convertCart, lockCartForCheckout } from '#modules/cart/actions/checkout_cart'
import { cartView, type ActiveCart, type CartOwner, type CartView } from '#modules/cart/queries'
import { quoteCheckout } from '#modules/checkout/actions/quote_checkout'
import { mapBounded } from '#modules/checkout/domain/bounded'
import {
  newOrderNumber,
  outOfStock,
  priceOrder,
  unavailableProblems,
  undeliverableProblems,
  type PlacedOrder,
} from '#modules/checkout/domain/placement'
import {
  codProblems,
  variantLabel,
  type CheckoutQuote,
  type QuotePaymentMethod,
} from '#modules/checkout/domain/quote'
import { checkoutLines } from '#modules/checkout/internal/checkout_lines'
import {
  checkAddressPlace,
  guestAddressSnapshot,
  ownAddressSnapshot,
  ownAddressDelivery,
  type AddressSnapshot,
  type GuestContact,
  type GuestPlace,
} from '#modules/identity/queries'
import { recordOrderReservations, reserveStock } from '#modules/inventory/actions/reserve_for_order'
import { deliveryFee, type DeliveryFee, type DeliveryPlace } from '#modules/logistics/delivery_fee'
import { deliveryPlace } from '#modules/checkout/domain/delivery_place'
import { createPlacedOrder } from '#modules/orders/actions/create_placed_order'
import { openCodOrdersOfAccount, openCodOrdersOfPhone } from '#modules/orders/queries'
import { createCodPayments } from '#modules/payments/actions/create_cod_payments'
import {
  idempotentTx,
  type IdempotencyScope,
  type IdempotentResponse,
} from '#modules/platform/idempotency'
import { sendJob } from '#modules/platform/jobs'
import { currentLegalVersions } from '#modules/platform/legal_documents'
import { codLimits, settingIn, wholeNumberSetting } from '#modules/platform/settings'

/*
 * `placeOrder` ⚷ for a signed-in customer or a guest (docs/05 §4.3, §4.4, §4.5,
 * §4.6, §4.7; 06 §13.4, §14.4; 01 FR-CHK-003 to FR-CHK-005, FR-CHK-007, §4.7; 02
 * AC-J05-01 to AC-J05-07, AC-J05-16; 00 A-60; R1-S parts 4f-i, 4f-ii and 4f-iii),
 * COD only. The order-placed emails are `notifications.dispatch` jobs sent in
 * the transaction (step 10), so none exists for an order that rolled back
 * (01 AC-FR-NOT-002-3); no `orders.acceptance_timeout` or
 * `orders.acceptance_reminder` is sent, since R1-S ships no acceptance timeout
 * (12 §9 part 6, OD-19), although every shop order still gets its
 * `acceptance_due_at`.
 *
 * Two callers, which the controller tells apart by whether a user is signed in
 * (decided 2026-11-29: a signed-in user never checks out as a guest, so the
 * guest path cannot get round the verified email check), as `quoteCheckout`
 * does:
 * - `user`: the account, the address and the cart are the user's.
 * - `guest`: the contact and the address are the ones in the request, and the
 *   cart is the one the cart cookie names (05 §4.1; 01 §4.7; 00 A-60). The order
 *   has no account: `customer_user_id` is null, so are the `actor_user_id` of its
 *   events and of its reservations' movements; it keeps the email the guest gave,
 *   if any, and the blind index of their phone (07 §5.3). No account check and no
 *   per-account COD count apply; every other step is the one below.
 *
 * The cart is the one of the store `shopId` names, or the marketplace's without one (01
 * FR-SHOP-016, store part S2), and the order keeps which it was (`orders.purchase_channel`): the
 * request has no member for it, and the store's marketplace switch never changes it.
 *
 * The controller has checked the kill switch, charged the limits (the user's
 * `place_order`; a guest's cart admission, `place_order_guest` and `guest_orders`),
 * refused unknown members and validated the body. This action:
 *
 * Before the transaction, with no lock (05 §4.1), the reads:
 * 1. A user's account state, as the controller loaded it: `active` with a
 *    verified email (else 403 `EMAIL_NOT_VERIFIED`) and a mobile number (else 422
 *    `required` on `phone`).
 * 2. The address. A user's is their own and not archived (else 404 `NOT_FOUND`,
 *    for a foreign, archived or unknown ID alike, T-SEC-006): one query that also
 *    builds the snapshot, the district and the phone's blind index. A guest's is
 *    checked as `createAddress` checks a place (422 `location_mismatch` on
 *    `address.local_level_code`, `ward_out_of_range` on `address.ward_no`), then
 *    snapshotted from the request (`guestAddressSnapshot`). That check judges the
 *    body, which a replay repeats, so it comes before the key and a refusal stores
 *    none.
 * 3. The delivery fee of every shop in the cart (`deliveryFee`, at most
 *    `FEE_FAN_OUT` at a time), because it may call the courier, which never runs
 *    inside a transaction (03 §11.4). Nothing is priced, so no courier is asked,
 *    for a refused account or address, for a cart that is empty or has another
 *    version than the customer reviewed, or for one that already shows a line
 *    gone or short (step 5 refuses it whatever the fees).
 * Every other refusal is answered inside the transaction, after the key: a retry
 * of an order already placed then gets its stored answer (05 §4.6), even when its
 * cart is converted, its address archived or the account's phone removed since.
 *
 * Then one transaction behind the idempotency key (`idempotentTx`, 72 hours; the
 * key row is its first statement and the response is stored before the commit),
 * in the order of 05 §4.3:
 * 4. The refusals of steps 1 and 2. The cart is locked (level 2 of 05 §4.4);
 *    none, or a `version` other than `cart_version`, is 409 `CART_CHANGED`,
 *    which is also what a second submission of a placed cart gets.
 * 5. Its lines are read (`checkoutLines`). A line whose shop is not `active`,
 *    product not `published` or variant not `active` or free is a reason: 409
 *    `CART_CHANGED` with `errors[]` on `lines.N` (`shop_unavailable`,
 *    `product_unavailable`, `variant_unavailable`). A price that differs from
 *    the one stored at add is not (step 7's total is the price guard, 05 §8.2).
 *    A line already short of stock in this read is 409 `OUT_OF_STOCK`, as step
 *    9 answers: the quote left a sold-out line out of its total, so comparing
 *    the totals would answer `PRICE_CHANGED` for it again and again.
 * 6. A shop without delivery to the address district is 422
 *    `DELIVERY_NOT_AVAILABLE` with an item for each of its lines.
 * 7. The order is priced from what this transaction read (`priceOrder`); a grand
 *    total other than `expected_grand_total_minor`, up or down, is 409
 *    `PRICE_CHANGED` with a fresh quote, which is made after the rollback.
 * 8. COD (05 §4.3 step 7; 01 AC-FR-CHK-007-1 to -4): the two limits are read in
 *    this transaction. A transaction-scoped advisory lock on the recipient phone
 *    serialises the placements for one phone, so the count of its open COD
 *    orders is exact (the account's are serialised by the cart lock); only
 *    `placeOrder` takes it, after the cart lock and before any stock row. A
 *    guest has no account, so only the phone's count applies to them. The first
 *    reason `codProblems` finds is 422 `COD_LIMIT_EXCEEDED`.
 * 9. Stock (`reserveStock`, level 7, in `variant_id` order): a line the update
 *    refuses rolls everything back, and the answer is 409 `OUT_OF_STOCK`, built
 *    after the rollback from the cart's current availability.
 * 10. The rows, in the order of 05 §4.3 step 9: the order, shop orders, items
 *    and events (`createPlacedOrder`), the reservations and `reserve` movements,
 *    the COD payments and their allocations, the `order.place` audit row, and the
 *    jobs, without a `singletonKey` (05 §4.7, so a job send never adds a wait to a
 *    business transaction): a `catalog.refresh_listing` for each product, and the
 *    emails, one `notifications.dispatch` for the `order.placed` event (the
 *    customer's email, one for the whole order) and one for the `shop_order.placed`
 *    event of each shop order (its shop's email), whose payloads carry IDs only
 *    (docs/07 §3.8; 05 §4.3 step 9 row "Jobs sent in TX"). A
 *    guest has no account to record, so their audit row (actor `customer`, no
 *    user) also says `guest`, `age_confirmed` and the versions of the legal
 *    documents the page links, as `signUp`'s `user.signup` row does (07 §5.3).
 * 11. The cart is `converted` and the answer, 201 with `present(placed)`, is
 *    stored on the key.
 *
 * A lock timeout on a stock row (`55P03`) is 409 `CONFLICT` with `Retry-After`
 * (the error handler); a deadlock is retried once by `withTx`.
 */
// What both callers say about the order.
type Placement = {
  // The store whose own cart is ordered, or null for the marketplace's.
  shopId: string | null
  paymentMethod: QuotePaymentMethod
  expectedGrandTotalMinor: number
  cartVersion: number
  customerNote: string | null
}

export type PlaceOrderUserCommand = Placement & {
  kind: 'user'
  userId: string
  // What the controller has loaded: the account's state, its phone and the email the order keeps.
  account: { status: string; emailVerified: boolean; hasPhone: boolean; email: string }
  addressId: string
}

export type PlaceOrderGuestCommand = Placement & {
  kind: 'guest'
  tokenHash: Buffer
  // The cart the guest's admission already found for the token (null: none), so it is read once.
  cart?: ActiveCart | null
  // The phone in E.164 and the email the guest gave (null: none), as the order keeps them.
  contact: GuestContact & { email: string | null }
  place: GuestPlace
}

export type PlaceOrderCommand = PlaceOrderUserCommand | PlaceOrderGuestCommand

export type PlaceOrderContext<T> = {
  requestId: string | null
  // The request's logger, for the fee's lines to carry its request ID (docs/09 §7.4 item 9).
  logger?: Logger
  ipHash: Buffer | null
  idempotency: IdempotencyScope
  // The stored and returned body (docs/09 §3.4: transformers stay out of modules).
  present: (placed: PlacedOrder) => T
}

/*
 * 409 `PRICE_CHANGED`, with the fresh quote for the controller to render into the
 * problem's `quote` member (06 §14.4 variant B): the client shows it and resends
 * with the new total and a new key.
 */
export class PriceChanged extends DomainError {
  constructor(readonly quote: CheckoutQuote) {
    super('PRICE_CHANGED', {
      detail: 'Prices changed since you reviewed your order. Please check the new total.',
    })
  }
}

// Thrown inside the transaction so it rolls back; the answer is made after it.
class PriceChangedMarker extends Error {
  constructor() {
    super('the order total is not the one the customer reviewed')
    this.name = 'PriceChangedMarker'
  }
}

class OutOfStockMarker extends Error {
  constructor(readonly variantId: string) {
    super('a variant has too few units available')
    this.name = 'OutOfStockMarker'
  }
}

// Shops whose delivery fee is asked for at once, as the quote asks.
const FEE_FAN_OUT = 4

// The cart notices that step 5 refuses in the transaction (05 §4.3 "Step 4 as built").
const REFUSED_NOTICE_KINDS: ReadonlySet<string> = new Set([
  'unavailable',
  'out_of_stock',
  'insufficient_stock',
])

const COMMISSION_KEY = 'default_commission_rate_bp'
const COMMISSION_DEFAULT = 1000
const SLA_KEY = 'vendor_acceptance_sla_hours'
const SLA_DEFAULT = 48

const cartChanged = () =>
  new DomainError('CART_CHANGED', {
    detail: 'Your cart is empty or has changed. Check it and try again.',
  })

/*
 * The 409 `OUT_OF_STOCK` of 05 §4.5, from the availability the cart shows after
 * the rollback (plain reads, no lock). A cart that no longer has the failed line
 * and has none short is a cart that changed.
 */
async function stockRefusal(owner: CartOwner, failedVariantId: string): Promise<DomainError> {
  const view = await cartView(owner)
  const lines = view.shops.flatMap((shop) =>
    shop.items.map((item) => ({
      cartItemId: item.id,
      variantId: item.variantId,
      title: item.product.title,
      variantLabel: variantLabel(item.options),
      quantity: item.quantity,
      available: item.available,
    }))
  )
  const refusal = outOfStock(lines, failedVariantId)
  return refusal ? new DomainError('OUT_OF_STOCK', refusal) : cartChanged()
}

// Why the account may not place an order now (05 §4.1), or null.
function accountRefusal(account: PlaceOrderUserCommand['account']): DomainError | null {
  if (account.status !== 'active' || !account.emailVerified) {
    return new DomainError('EMAIL_NOT_VERIFIED', {
      detail: 'Verify your email address to check out.',
    })
  }
  if (!account.hasPhone) {
    return new DomainError('VALIDATION_FAILED', {
      detail: 'Some fields need attention.',
      errors: [
        {
          field: 'phone',
          code: 'required',
          message: 'Add a mobile number to your account to check out.',
        },
      ],
    })
  }
  return null
}

// What the reads before the transaction found, for either caller (05 §4.1).
type Prepared = {
  owner: CartOwner
  // A user's account refusal, answered inside the transaction; a guest has none.
  refusal: DomainError | null
  // Null for a user's address that is not found (404, inside the transaction); a guest's is built.
  address: AddressSnapshot | null
  // Where the delivery fee is priced to, as the quote built it; null with `address`.
  destination: DeliveryPlace | null
  // The cart, read without a lock; null when nothing was priced (a refusal, or no address).
  view: CartView | null
  // Null for a guest: their order and the rows of it name no user.
  customerUserId: string | null
  // The email the order keeps: the account's, or the one a guest gave.
  email: string | null
}

async function prepare(command: PlaceOrderCommand): Promise<Prepared> {
  if (command.kind === 'user') {
    const refusal = accountRefusal(command.account)
    const address = refusal ? null : await ownAddressSnapshot(command.userId, command.addressId)
    const owner: CartOwner = { kind: 'user', userId: command.userId, shopId: command.shopId }
    const saved = address ? await ownAddressDelivery(command.userId, command.addressId) : null
    return {
      owner,
      refusal,
      address,
      destination:
        address && saved
          ? deliveryPlace({
              districtCode: saved.districtCode,
              localLevelName: address.snapshot.local_level_name_en,
              areaTole: saved.areaTole,
              pin: saved.pin,
            })
          : null,
      view: address ? await cartView(owner) : null,
      customerUserId: command.userId,
      email: command.account.email,
    }
  }
  await checkAddressPlace(command.place, { fieldPrefix: 'address.' })
  const owner: CartOwner = {
    kind: 'guest',
    tokenHash: command.tokenHash,
    shopId: command.shopId,
  }
  const address = await guestAddressSnapshot(command.contact, command.place)
  return {
    owner,
    refusal: null,
    address,
    destination: deliveryPlace({
      districtCode: command.place.districtCode,
      localLevelName: address.snapshot.local_level_name_en,
      areaTole: command.place.areaTole,
      pin: command.place.location ?? null,
    }),
    view: await cartView(owner, { cart: command.cart }),
    customerUserId: null,
    email: command.contact.email,
  }
}

export async function placeOrder<T>(
  command: PlaceOrderCommand,
  context: PlaceOrderContext<T>
): Promise<IdempotentResponse<T>> {
  const { owner, refusal, address, destination, view, customerUserId, email } =
    await prepare(command)
  // A line the cart already shows as gone or short is refused in step 5 whatever the fees, as the
  // quote asks no courier for a shop with nothing to buy.
  const refusedLine = view?.notices.some((notice) => REFUSED_NOTICE_KINDS.has(notice.kind)) ?? false
  const fees = new Map<string, DeliveryFee>(
    destination &&
      view &&
      !refusedLine &&
      view.shops.length > 0 &&
      view.version === command.cartVersion
      ? await mapBounded(view.shops, FEE_FAN_OUT, async (shop) => {
          const fee = await deliveryFee(shop.id, destination, { logger: context.logger })
          return [shop.id, fee] as const
        })
      : []
  )

  try {
    return await idempotentTx(context.idempotency, async (trx, keyId) => {
      if (refusal) throw refusal
      if (!address) throw new DomainError('NOT_FOUND')
      const cart = await lockCartForCheckout(trx, owner)
      if (!cart || cart.version !== command.cartVersion) throw cartChanged()

      const lines = await checkoutLines(trx, cart.id)
      if (lines.length === 0) throw cartChanged()
      const unavailable = unavailableProblems(lines)
      if (unavailable.length > 0) {
        throw new DomainError('CART_CHANGED', {
          detail: 'Some items in your cart are no longer available.',
          errors: unavailable,
        })
      }
      // A line short already: the quote left a sold-out one out of its total (05 §4.3 step 4).
      const short = lines.find((line) => line.available < line.quantity)
      if (short) throw new OutOfStockMarker(short.variantId)
      /*
       * The fees were fetched for this cart's shops unless the unlocked read saw a line gone or
       * short. Stock and catalog status change without a cart version, so that line may be fine by
       * now: the request is answered 409 `CONFLICT` to retry, and a retry with the same key reads
       * and prices the cart again (05 §4.3, "Step 4 as built").
       */
      if (lines.some((line) => !fees.has(line.shopId))) {
        if (!refusedLine) throw cartChanged()
        throw new DomainError('CONFLICT', {
          detail: 'Your cart changed while the order was being placed. Try again.',
          retryAfterSeconds: 2,
        })
      }
      const undeliverable = undeliverableProblems(lines, fees, address.districtName)
      if (undeliverable.length > 0) {
        throw new DomainError('DELIVERY_NOT_AVAILABLE', {
          detail: 'Some items cannot be delivered to this address.',
          errors: undeliverable,
        })
      }

      const commissionDefault = wholeNumberSetting(
        COMMISSION_KEY,
        await settingIn<unknown>(trx, COMMISSION_KEY, COMMISSION_DEFAULT),
        COMMISSION_DEFAULT
      )
      const acceptanceHours = wholeNumberSetting(
        SLA_KEY,
        await settingIn<unknown>(trx, SLA_KEY, SLA_DEFAULT),
        SLA_DEFAULT
      )
      const priced = priceOrder(lines, fees, commissionDefault)
      if (priced.grandTotalMinor !== command.expectedGrandTotalMinor) {
        throw new PriceChangedMarker()
      }

      const { maxOrderValueMinor, maxOpenOrders } = await codLimits(trx)
      await trx.rawQuery('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [
        `cod_phone:${address.recipientPhoneHash.toString('hex')}`,
      ])
      const problems = codProblems({
        grandTotalMinor: priced.grandTotalMinor,
        maxOrderValueMinor,
        maxOpenOrders,
        openOrdersOfAccount:
          customerUserId === null
            ? 0
            : await openCodOrdersOfAccount(customerUserId, { client: trx }),
        openOrdersOfPhone: await openCodOrdersOfPhone(address.recipientPhoneHash, { client: trx }),
      })
      if (problems.length > 0) {
        throw new DomainError('COD_LIMIT_EXCEEDED', { detail: problems[0].message })
      }

      const reserved = await reserveStock(
        trx,
        lines.map(({ shopId, variantId, quantity }) => ({ shopId, variantId, quantity }))
      )
      if (!reserved.ok) throw new OutOfStockMarker(reserved.variantId)

      const created = await createPlacedOrder(
        trx,
        {
          customerUserId,
          purchaseChannel: command.shopId === null ? 'marketplace' : 'storefront',
          paymentMethod: command.paymentMethod,
          itemsSubtotalMinor: priced.itemsSubtotalMinor,
          shippingTotalMinor: priced.shippingTotalMinor,
          grandTotalMinor: priced.grandTotalMinor,
          shippingAddress: address.snapshot,
          districtCode: address.districtCode,
          email,
          contactPhoneHash: address.recipientPhoneHash,
          customerNote: command.customerNote,
          idempotencyKeyId: keyId,
          requestId: context.requestId,
          acceptanceHours,
          shopOrders: priced.shopOrders,
        },
        newOrderNumber
      )
      await recordOrderReservations(trx, {
        orderId: created.id,
        customerUserId,
        requestId: context.requestId,
        items: created.items.map((item) => ({
          orderItemId: item.id,
          shopId: item.shopId,
          variantId: item.variantId,
          quantity: item.quantity,
        })),
      })
      await createCodPayments(trx, { orderId: created.id, shopOrders: created.shopOrders })
      // What only a guest's row says: with no account, it records the 18+ confirmation the
      // validator checked and the document versions the page links (07 §5.3).
      const guestRecord: Record<string, AuditValue> =
        command.kind === 'guest'
          ? { guest: true, age_confirmed: true, legal_document_versions: currentLegalVersions() }
          : {}
      await recordAudit(trx, {
        actorType: 'customer',
        actorUserId: customerUserId,
        action: 'order.place',
        subjectType: 'order',
        subjectId: created.id,
        requestId: context.requestId,
        ipHash: context.ipHash,
        changes: {
          status: 'placed',
          payment_method: command.paymentMethod,
          grand_total_minor: priced.grandTotalMinor,
          shop_order_numbers: created.shopOrders.map((shopOrder) => shopOrder.number),
          ...guestRecord,
        },
      })
      for (const productId of new Set(lines.map((line) => line.productId))) {
        await sendJob(trx, 'catalog.refresh_listing', {
          product_id: productId,
          request_id: context.requestId,
          causation_id: null,
        })
      }
      // The emails: the dispatch job makes a delivery row for each recipient, and its own key
      // keeps a replay from making a second (04a §14.3); they leave only when this commits.
      await sendJob(trx, 'notifications.dispatch', {
        event: 'order.placed',
        order_id: created.id,
        request_id: context.requestId,
        causation_id: null,
      })
      for (const shopOrder of created.shopOrders) {
        await sendJob(trx, 'notifications.dispatch', {
          event: 'shop_order.placed',
          shop_order_id: shopOrder.id,
          request_id: context.requestId,
          causation_id: null,
        })
      }
      await convertCart(trx, cart.id)

      // `created.shopOrders` runs in the order of `priced.shopOrders`.
      const placed: PlacedOrder = {
        number: created.number,
        status: 'placed',
        paymentMethod: command.paymentMethod,
        placedAt: created.placedAt,
        grandTotalMinor: priced.grandTotalMinor,
        shopOrders: created.shopOrders.map((shopOrder, index) => ({
          number: shopOrder.number,
          shopSlug: priced.shopOrders[index].shopSlug,
          shopName: priced.shopOrders[index].shopName,
          status: 'awaiting_acceptance',
          totalMinor: shopOrder.totalMinor,
        })),
      }
      return { status: 201, body: context.present(placed) }
    })
  } catch (error) {
    if (error instanceof PriceChangedMarker) {
      throw new PriceChanged(
        await quoteCheckout(
          command.kind === 'user'
            ? {
                kind: 'user',
                shopId: command.shopId,
                userId: command.userId,
                account: {
                  status: command.account.status,
                  emailVerified: command.account.emailVerified,
                },
                addressId: command.addressId,
              }
            : {
                kind: 'guest',
                shopId: command.shopId,
                tokenHash: command.tokenHash,
                place: command.place,
                recipientPhoneE164: command.contact.phoneE164,
              },
          { logger: context.logger }
        )
      )
    }
    if (error instanceof OutOfStockMarker) throw await stockRefusal(owner, error.variantId)
    throw error
  }
}
