import { SHIPMENT_STATUSES, type ShipmentStatus } from '#modules/orders/domain/shipment_status'
import { PARCEL_STEP_OF, PARCEL_STEPS, type ParcelStep } from '#shared/orders/parcel_step'

// Every shipment status is decided there: a new one does not compile here until it is.
const STEP_OF: Record<ShipmentStatus, ParcelStep | null> = PARCEL_STEP_OF

export const shipmentStatusesAt = (step: ParcelStep): ShipmentStatus[] =>
  SHIPMENT_STATUSES.filter((status) => STEP_OF[status] === step)

export { PARCEL_STEPS, type ParcelStep }
