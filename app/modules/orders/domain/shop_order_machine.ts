import { defineMachine } from '#modules/platform/state_machine'
import type { ShopOrderStatus } from '#modules/orders/domain/shop_order_status'

/*
 * The shop order's transitions (docs/05 §6.1 diagram): the actions of the
 * `orders` module assert them (`assertTransition`) before the compare-and-set.
 * `accepted → rejected` is the vendor rejecting every remaining unit before the
 * shipment leaves (R1-S part 6b-i builds the whole-order rejection only);
 * `accepted → cancelled` is an admin cancellation or a parcel returned to origin.
 */
export const SHOP_ORDER = defineMachine<ShopOrderStatus>('shop_order', [
  ['awaiting_payment', 'awaiting_acceptance'],
  ['awaiting_payment', 'cancelled'],
  ['awaiting_acceptance', 'accepted'],
  ['awaiting_acceptance', 'rejected'],
  ['awaiting_acceptance', 'cancelled'],
  ['accepted', 'rejected'],
  ['accepted', 'cancelled'],
  ['accepted', 'completed'],
])
