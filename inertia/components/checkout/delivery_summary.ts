import { pinFor, type LocationPin } from '@shared/location/pin'
import { t as accountText } from '~/lib/i18n'
import { t } from '~/lib/checkout_text'
import type { SavedAddress } from '~/components/account/address_form'
import type { DeliverySummary, GuestDetails } from '~/components/checkout/checkout_types'

/*
 * Where an order goes, as words (docs/08 §11.4 "Review step"; 02 J-05 step 4;
 * R1-S part 4g-ii): a place on one line, and the summary the review step shows
 * under "Delivery address". The words come from the checkout catalog, so a
 * place is one sentence with named placeholders (08 §11.8).
 */
type PlaceValues = {
  area: string
  local_level: string
  ward: string | number
  district: string
  province: string
  landmark?: string | null
}

// The area (and landmark), the local level, its ward, the district and the province.
export function placeLine(values: PlaceValues) {
  const { landmark, ...rest } = values
  return landmark
    ? t('checkout.page.address_line_landmark', { ...rest, landmark })
    : t('checkout.page.address_line', rest)
}

// What a place line adds when a delivery pin goes with it.
const pinned = (location: LocationPin | null) => (location ? t('checkout.page.address_pinned') : '')

// A saved address: its recipient, the last four digits of its phone only (07 §5.5), its place.
export function summaryOfAddress(address: SavedAddress): DeliverySummary {
  return {
    name: address.recipient_name,
    phone: accountText('account.addresses.phone', { last4: address.recipient_phone_last4 }),
    email: null,
    place:
      placeLine({
        area: address.area_tole,
        local_level: address.local_level_name,
        ward: address.ward_no,
        district: address.district_name,
        province: address.province_name,
        landmark: address.street_landmark,
      }) + pinned(address.location),
    district: address.district_name,
  }
}

// A guest: what they typed, with the names of the places they chose.
export function summaryOfGuest(details: GuestDetails): DeliverySummary {
  const { guest, address } = details.values
  const email = guest.email.trim()
  const landmark = address.street_landmark.trim()
  return {
    name: guest.name.trim(),
    phone: guest.phone.trim(),
    email: email === '' ? null : email,
    place:
      placeLine({
        area: address.area_tole.trim(),
        local_level: details.names.local_level,
        ward: address.ward_no,
        district: details.names.district,
        province: details.names.province,
        landmark: landmark === '' ? null : landmark,
      }) + pinned(pinFor(address.location, address.location_for, address)),
    district: details.names.district,
  }
}
