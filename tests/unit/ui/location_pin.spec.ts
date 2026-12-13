import { test } from '@japa/runner'
import { guestQuoteBody, type GuestValues } from '#shared/ui/checkout_review'
import { isRough, mapsUrl, pinFor, placeKey, readPin } from '#shared/location/pin'

/*
 * T-UI-064 (the delivery location pin of the address forms; docs/08 §4.3): a
 * browser reading is rounded to what the server stores, one outside Nepal is
 * not kept, a wide one is called rough, and a guest's pin travels with the
 * address of the quote and order bodies.
 */
const reading = { latitude: 27.71541234567, longitude: 85.31217861, accuracy: 13.6 }
const pin = { latitude: 27.715412, longitude: 85.312179, accuracy_m: 14 }

const values: GuestValues = {
  guest: { name: 'Sita', phone: '9841234567', email: '' },
  address: {
    province_code: '3',
    district_code: '306',
    local_level_code: '30608',
    ward_no: '5',
    area_tole: 'Thamel',
    street_landmark: '',
    location: null,
    location_for: '',
  },
}

test.group('T-UI-064 the delivery location pin in the address forms', () => {
  test('T-UI-064 a reading is rounded to six decimals and whole metres', ({ assert }) => {
    assert.deepEqual(readPin(reading), pin)
  })

  test('T-UI-064 a reading outside Nepal, or not a number, is not kept', ({ assert }) => {
    assert.isNull(readPin({ ...reading, latitude: 19.07, longitude: 72.87 }))
    assert.isNull(readPin({ ...reading, accuracy: Number.NaN }))
    // Wider than the server takes: capped, so the form never builds a body it refuses.
    assert.equal(readPin({ ...reading, accuracy: 250_000 })?.accuracy_m, 100_000)
  })

  test('T-UI-064 a reading wider than 100 m is rough', ({ assert }) => {
    assert.isFalse(isRough({ ...pin, accuracy_m: 100 }))
    assert.isTrue(isRough({ ...pin, accuracy_m: 101 }))
  })

  test('T-UI-064 the map link is the documented Google Maps search URL', ({ assert }) => {
    assert.equal(
      mapsUrl(pin),
      'https://www.google.com/maps/search/?api=1&query=27.715412,85.312179'
    )
  })

  test("T-UI-064 a guest's pin goes with the address of the quote, and no pin adds no member", ({
    assert,
  }) => {
    const without = guestQuoteBody(values)
    assert.notProperty('address' in without ? without.address : {}, 'location')
    const withPin = guestQuoteBody({ ...values, address: { ...values.address, location: pin } })
    assert.deepEqual('address' in withPin ? withPin.address.location : null, pin)
  })

  test('T-UI-064 a pin belongs to the place it was taken for: another ward leaves it out, the same one brings it back', ({
    assert,
  }) => {
    const takenFor = placeKey(values.address)
    assert.notEqual(takenFor, '')
    assert.equal(placeKey({ ...values.address, ward_no: 5 }), takenFor)
    assert.deepEqual(pinFor(pin, takenFor, values.address), pin)
    assert.isNull(pinFor(pin, takenFor, { ...values.address, ward_no: '6' }))
    assert.isNull(pinFor(pin, takenFor, { ...values.address, district_code: '' }))
    // Taken before the place was chosen: it goes with whatever is chosen next.
    assert.equal(placeKey({ ...values.address, ward_no: '' }), '')
    assert.deepEqual(pinFor(pin, '', values.address), pin)

    const moved = guestQuoteBody({
      ...values,
      address: { ...values.address, ward_no: '6', location: pin, location_for: takenFor },
    })
    assert.notProperty('address' in moved ? moved.address : {}, 'location')
  })
})
