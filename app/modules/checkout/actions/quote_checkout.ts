import { deliveryPlace } from '#modules/checkout/domain/delivery_place'
import type { LocationPin } from '#shared/location/pin'
import type { Logger } from '@adonisjs/core/logger'
import { DomainError } from '#exceptions/domain_error'
import { cartView, type ActiveCart, type CartOwner, type CartView } from '#modules/cart/queries'
import { mapBounded } from '#modules/checkout/domain/bounded'
import {
  buildQuote,
  hasBuyableLine,
  isBlockingNotice,
  variantLabel,
  type CheckoutQuote,
  type QuoteGroupInput,
  type QuoteLine,
  type QuoteNotice,
} from '#modules/checkout/domain/quote'
import { checkAddressPlace, ownAddressDelivery, type AddressPlace } from '#modules/identity/queries'
import { deliveryFee } from '#modules/logistics/delivery_fee'
import { placeNames } from '#modules/logistics/queries'
import { phoneBlindIndex } from '#modules/platform/crypto/blind_index'
import { codLimits } from '#modules/platform/settings'
import { openCodOrdersOfAccount, openCodOrdersOfPhone } from '#modules/orders/queries'

/*
 * `quoteCheckout` (docs/06 §13.4, §14.4; 05 §3.3, §4.1; 01 FR-CHK-001,
 * FR-CHK-007; 02 AC-J05-08, AC-J05-09; 00 A-60; R1-S part 4e): prices the
 * caller's active cart for an address, for review before `placeOrder`. A read:
 * it writes nothing, takes no lock and opens no transaction, because the
 * delivery fee may call the courier, which never runs inside one (docs/03
 * §11.4, `deliveryFee`). The kill switch is checked by the controller before
 * anything else (`assertCheckoutOpen`).
 *
 * The cart is the one of the store `shopId` names, or the marketplace's without one
 * (01 FR-SHOP-016, store part S2).
 *
 * Two callers, which the controller tells apart by whether a user is signed
 * in (decided 2026-11-29: a signed-in user never checks out as a guest):
 * - `user`: the account must be `active` with a verified email (403
 *   `EMAIL_NOT_VERIFIED`), and the address one of the user's own, not archived
 *   (404 `NOT_FOUND` for a foreign, archived or unknown ID alike, T-SEC-006).
 *   The cart is the user's.
 * - `guest`: the address is the one in the request, checked as `createAddress`
 *   checks a place (422 `location_mismatch` on `address.local_level_code` and
 *   `ward_out_of_range` on `address.ward_no`, named by where the member sits in
 *   the body). The cart is the one the guest cookie names; its owner comes from
 *   the controller.
 * The address is checked before the cart, so a foreign `address_id` is 404
 * whatever the cart holds. No active cart, or one without lines, is 409
 * `CART_CHANGED`.
 *
 * The groups, lines, problems, totals and the COD rules are
 * `domain/quote.ts`. Here: the delivery fee of each group that has something
 * to buy (`deliveryFee`; a group of only sold-out or unavailable lines is not
 * priced and the courier is not asked), at most `FEE_FAN_OUT` shops at a time
 * so a cart of many shops does not open that many courier calls and read
 * chains at once, the two COD settings (`codLimits`, read on the plain
 * connection, as 04a §15.1 reads values that move money where they are used),
 * and the open COD orders of the account (a user only) and of the recipient
 * phone, which is the blind index of the address's phone for a saved address
 * or of the guest's number (A-60). The request's logger, when the controller
 * gives it, is passed to `deliveryFee`, so the lines of a failed courier quote
 * carry the request ID (docs/09 §7.4 item 9).
 */
export type QuoteCheckoutCommand = { shopId: string | null } & (
  | {
      kind: 'user'
      userId: string
      // What the account check has loaded: both must hold (FR-IAM-002, FR-CHK-001).
      account: { status: string; emailVerified: boolean }
      addressId: string
    }
  | {
      kind: 'guest'
      tokenHash: Buffer
      // The cart the guest's admission already found for the token (null: none), so it is not read twice.
      cart?: ActiveCart | null
      // The guest's address in the request: the place, the area and the pin price the delivery.
      place: AddressPlace & { areaTole: string; location?: LocationPin | null }
      // The guest's number in E.164; it is the recipient phone of this checkout.
      recipientPhoneE164: string
    }
)

// What the request gives the action beside the command: its logger, which carries the request ID.
export type QuoteCheckoutContext = { logger?: Logger }

// Shops whose delivery fee is asked for at once.
const FEE_FAN_OUT = 4

// The blocking notices of one line, in the cart's order.
function noticesOf(view: CartView): Map<string, QuoteNotice[]> {
  const byLine = new Map<string, QuoteNotice[]>()
  for (const notice of view.notices) {
    if (notice.cartItemId === null || !isBlockingNotice(notice.kind)) continue
    const list = byLine.get(notice.cartItemId) ?? []
    list.push({ kind: notice.kind, available: notice.available })
    byLine.set(notice.cartItemId, list)
  }
  return byLine
}

function linesOf(shop: CartView['shops'][number], notices: Map<string, QuoteNotice[]>) {
  return shop.items.map(
    (item): QuoteLine => ({
      cartItemId: item.id,
      title: item.product.title,
      variantLabel: variantLabel(item.options),
      quantity: item.quantity,
      unitPriceMinor: item.unitPriceMinor,
      lineTotalMinor: item.unitPriceMinor * item.quantity,
      notices: notices.get(item.id) ?? [],
    })
  )
}

export async function quoteCheckout(
  command: QuoteCheckoutCommand,
  context: QuoteCheckoutContext = {}
): Promise<CheckoutQuote> {
  let owner: CartOwner
  let admittedCart: ActiveCart | null | undefined
  let districtCode: string
  let localLevelCode: string
  let phoneHash: Buffer
  let accountUserId: string | null
  let areaTole: string
  let pin: LocationPin | null
  if (command.kind === 'user') {
    if (command.account.status !== 'active' || !command.account.emailVerified) {
      throw new DomainError('EMAIL_NOT_VERIFIED', {
        detail: 'Verify your email address to check out.',
      })
    }
    const address = await ownAddressDelivery(command.userId, command.addressId)
    if (!address) throw new DomainError('NOT_FOUND')
    owner = { kind: 'user', userId: command.userId, shopId: command.shopId }
    admittedCart = undefined
    districtCode = address.districtCode
    localLevelCode = address.localLevelCode
    phoneHash = address.recipientPhoneHash
    areaTole = address.areaTole
    pin = address.pin
    accountUserId = command.userId
  } else {
    await checkAddressPlace(command.place, { fieldPrefix: 'address.' })
    owner = { kind: 'guest', tokenHash: command.tokenHash, shopId: command.shopId }
    admittedCart = command.cart
    districtCode = command.place.districtCode
    localLevelCode = command.place.localLevelCode
    phoneHash = phoneBlindIndex(command.recipientPhoneE164)
    areaTole = command.place.areaTole
    pin = command.place.location ?? null
    accountUserId = null
  }

  const view = await cartView(owner, { cart: admittedCart })
  if (view.shops.length === 0) {
    throw new DomainError('CART_CHANGED', {
      detail: 'Your cart is empty or has changed. Check it and try again.',
    })
  }

  const notices = noticesOf(view)
  const groupLines = view.shops.map((shop) => linesOf(shop, notices))
  // Only a group with something to buy is priced for delivery; the others stay null, with no problem.
  const priced = view.shops.flatMap((shop, index) =>
    hasBuyableLine(groupLines[index]) ? [{ shop, index }] : []
  )
  const names = await placeNames([localLevelCode])
  const localLevelName = names.get(localLevelCode)?.localLevel ?? null
  const destination = deliveryPlace({ districtCode, localLevelName, areaTole, pin })
  const fees = new Map(
    await mapBounded(priced, FEE_FAN_OUT, async ({ shop, index }) => {
      const fee = await deliveryFee(shop.id, destination, { logger: context.logger })
      return [index, fee] as const
    })
  )
  const groups = view.shops.map((shop, index): QuoteGroupInput => {
    const fee = fees.get(index)
    return {
      shop: { slug: shop.slug, name: shop.name },
      lines: groupLines[index],
      itemsSubtotalMinor: shop.itemsSubtotalMinor,
      delivery:
        fee?.available === true
          ? {
              shippingFeeMinor: fee.feeMinor,
              estimateDays: { min: fee.estMinDays, max: fee.estMaxDays },
            }
          : null,
    }
  })

  /*
   * The district's name only when a delivery problem will name it, that is when a group that was
   * asked does not deliver. The raw code stands in when the reference data has no name for the
   * local level (`placeNames` reads inactive units too, so that is rare): a message with the code
   * beats none.
   */
  let districtName = districtCode
  if (priced.some(({ index }) => groups[index].delivery === null)) {
    districtName = names.get(localLevelCode)?.district ?? districtCode
  }

  const { maxOrderValueMinor, maxOpenOrders } = await codLimits()
  const openOrdersOfAccount =
    accountUserId === null ? 0 : await openCodOrdersOfAccount(accountUserId)
  const openOrdersOfPhone = await openCodOrdersOfPhone(phoneHash)

  return buildQuote({
    cartVersion: view.version,
    groups,
    districtName,
    cod: { maxOrderValueMinor, maxOpenOrders, openOrdersOfAccount, openOrdersOfPhone },
  })
}
