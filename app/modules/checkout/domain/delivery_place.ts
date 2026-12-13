import type { DeliveryPlace } from '#modules/logistics/delivery_fee'
import type { LocationPin } from '#shared/location/pin'

/*
 * The customer's place as the delivery fee reads it (docs/05 §3.3): a quote
 * and the order placed from it build it from the same address, so they are
 * priced to the same branch. The searched place name a pin carries (`near`)
 * counts as part of the area.
 */
export function deliveryPlace(address: {
  districtCode: string
  localLevelName: string | null
  areaTole: string
  pin: LocationPin | null | undefined
}): DeliveryPlace {
  return {
    districtCode: address.districtCode,
    localLevelName: address.localLevelName,
    areaTole: [address.areaTole, address.pin?.near].filter(Boolean).join(', '),
    pin: address.pin ? { latitude: address.pin.latitude, longitude: address.pin.longitude } : null,
  }
}
