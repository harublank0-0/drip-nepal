import { SHIPMENT_STATUSES, type ShipmentStatus } from '#modules/orders/domain/shipment_status'
import {
  DELIVERY_STEPS,
  PARCEL_STEP_OF,
  PARCEL_STEPS,
  type DeliveryStep,
  type ParcelStep,
} from '#shared/orders/parcel_step'

// Every shipment status is decided there: a new one does not compile here until it is.
const STEP_OF: Record<ShipmentStatus, ParcelStep | null> = PARCEL_STEP_OF

export const shipmentStatusesAt = (step: ParcelStep): ShipmentStatus[] =>
  SHIPMENT_STATUSES.filter((status) => STEP_OF[status] === step)

// The statuses of a parcel at a step of the delivery queue.
export function deliveryStatusesAt(step: DeliveryStep): ShipmentStatus[] {
  if (step === 'delivered') return ['delivered']
  if (step === 'returned') return ['returned_to_origin']
  return shipmentStatusesAt(step)
}

export { DELIVERY_STEPS, PARCEL_STEPS, type DeliveryStep, type ParcelStep }
