import vine from '@vinejs/vine'
import { CUSTOMER_CANCEL_REASONS } from '#shared/constants/orders'
import { nepalMobile } from '#validators/support/nepal_mobile'

// `cancelMyShopOrder` and `cancelTrackedShopOrder` (docs/06 §13.4); a guest sends the order's phone.
export const CANCEL_MY_ORDER_MEMBERS = ['reason'] as const
export const cancelMyShopOrderValidator = vine.create({
  reason: vine.enum(CUSTOMER_CANCEL_REASONS),
})

export const CANCEL_TRACKED_ORDER_MEMBERS = ['reason', 'phone'] as const
export const cancelTrackedShopOrderValidator = vine.create({
  reason: vine.enum(CUSTOMER_CANCEL_REASONS),
  phone: nepalMobile(),
})
