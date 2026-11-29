import db from '@adonisjs/lucid/services/db'
import { DomainError } from '#exceptions/domain_error'
import { cartView, type CartOwner, type CartView } from '#modules/cart/queries'
import {
  buildQuote,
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
import { settingIn } from '#modules/platform/settings'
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
 * `domain/quote.ts`. Here: the delivery fee of each group (`deliveryFee`, in
 * parallel: one shop is one call, and several shops should not wait on each
 * other's courier), the two COD settings (read on the plain connection, as
 * 04a §15.1 reads values that move money where they are used), and the open
 * COD orders of the account (a user only) and of the recipient phone, which is
 * the blind index of the address's phone for a saved address or of the guest's
 * number (A-60).
 */
export type QuoteCheckoutCommand =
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
      place: AddressPlace
      // The guest's number in E.164; it is the recipient phone of this checkout.
      recipientPhoneE164: string
    }

const DEFAULT_COD_MAX_ORDER_VALUE_MINOR = 2_000_000
const DEFAULT_COD_MAX_OPEN_ORDERS = 3

// A settings value that must be a whole number; the seeded default otherwise.
async function integerSetting(key: string, fallback: number): Promise<number> {
  const value = await settingIn<unknown>(db.connection(), key, fallback)
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : fallback
}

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

export async function quoteCheckout(command: QuoteCheckoutCommand): Promise<CheckoutQuote> {
  let owner: CartOwner
  let districtCode: string
  let localLevelCode: string
  let phoneHash: Buffer
  let accountUserId: string | null
  if (command.kind === 'user') {
    if (command.account.status !== 'active' || !command.account.emailVerified) {
      throw new DomainError('EMAIL_NOT_VERIFIED', {
        detail: 'Verify your email address to check out.',
      })
    }
    const address = await ownAddressDelivery(command.userId, command.addressId)
    if (!address) throw new DomainError('NOT_FOUND')
    owner = { kind: 'user', userId: command.userId }
    districtCode = address.districtCode
    localLevelCode = address.localLevelCode
    phoneHash = address.recipientPhoneHash
    accountUserId = command.userId
  } else {
    await checkAddressPlace(command.place, { fieldPrefix: 'address.' })
    owner = { kind: 'guest', tokenHash: command.tokenHash }
    districtCode = command.place.districtCode
    localLevelCode = command.place.localLevelCode
    phoneHash = phoneBlindIndex(command.recipientPhoneE164)
    accountUserId = null
  }

  const view = await cartView(owner)
  if (view.shops.length === 0) {
    throw new DomainError('CART_CHANGED', {
      detail: 'Your cart is empty or has changed. Check it and try again.',
    })
  }

  const notices = noticesOf(view)
  const fees = await Promise.all(view.shops.map((shop) => deliveryFee(shop.id, districtCode)))
  const groups = view.shops.map((shop, index): QuoteGroupInput => {
    const fee = fees[index]
    return {
      shop: { slug: shop.slug, name: shop.name },
      lines: linesOf(shop, notices),
      itemsSubtotalMinor: shop.itemsSubtotalMinor,
      delivery: fee.available
        ? {
            shippingFeeMinor: fee.feeMinor,
            estimateDays: { min: fee.estMinDays, max: fee.estMaxDays },
          }
        : null,
    }
  })

  // The district's name only when a problem will name it.
  let districtName = districtCode
  if (groups.some((group) => group.delivery === null)) {
    const names = await placeNames([localLevelCode])
    districtName = names.get(localLevelCode)?.district ?? districtCode
  }

  const maxOrderValueMinor = await integerSetting(
    'cod_max_order_value_minor',
    DEFAULT_COD_MAX_ORDER_VALUE_MINOR
  )
  const maxOpenOrders = await integerSetting(
    'cod_max_open_orders_per_customer',
    DEFAULT_COD_MAX_OPEN_ORDERS
  )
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
