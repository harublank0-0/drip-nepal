import { PARCEL_STEP_OF, type ParcelStep } from '../orders/parcel_step.js'

/*
 * What a seller does next with an order (01 FR-SHOP-017), from what its row in the list tells: the
 * order's status, its parcel's and its cash's. Null when nothing is left to do. Pure, and only a
 * hint: the order's page offers the actions and the server decides them.
 */
export type OrderNextStep = 'confirm' | ParcelStep | 'record_cash'

export function orderNextStep(order: {
  status: string
  shipment_status: string | null
  payment: { method: string; status: string }
}): OrderNextStep | null {
  if (order.status === 'awaiting_acceptance') return 'confirm'
  if (order.status !== 'accepted') return null
  const { shipment_status: parcel, payment } = order
  if (
    parcel === 'delivered' &&
    payment.method === 'cod' &&
    payment.status === 'awaiting_collection'
  ) {
    return 'record_cash'
  }
  const steps: Record<string, ParcelStep | null> = PARCEL_STEP_OF
  return parcel === null ? null : (steps[parcel] ?? null)
}
