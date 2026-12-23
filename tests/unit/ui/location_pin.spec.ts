import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from '@japa/runner'
import { guestQuoteBody, type GuestValues } from '#shared/ui/checkout_review'
import {
  isRough,
  mapsUrl,
  movedPin,
  pinFor,
  placeKey,
  readPin,
  roundPin,
  searchedPin,
} from '#shared/location/pin'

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

/*
 * T-UI-067 (searching for a place and moving the marker; docs/08 §4.3): a
 * searched pin carries the place's name, a moved one is the customer's own
 * point, and neither leaves Nepal.
 */
test.group('T-UI-067 a pin searched for or moved by hand', () => {
  const place = {
    name: 'Civil Mall',
    context: 'Sundhara, Kathmandu',
    latitude: 27.69923456,
    longitude: 85.3123,
  }

  test('T-UI-067 a picked place is the pin, named, with no accuracy of its own', ({ assert }) => {
    assert.deepEqual(searchedPin(place), {
      latitude: 27.699235,
      longitude: 85.3123,
      accuracy_m: 0,
      near: 'Civil Mall, Sundhara, Kathmandu',
    })
    assert.equal(searchedPin({ ...place, context: '' })?.near, 'Civil Mall')
    assert.equal([...searchedPin({ ...place, name: 'x'.repeat(200) })!.near!].length, 100)
    assert.isNull(searchedPin({ ...place, latitude: 19.07 }))
  })

  test('T-UI-067 a moved marker is a point of its own, without the place name', ({ assert }) => {
    assert.deepEqual(movedPin(27.69923456, 85.3123), {
      latitude: 27.699235,
      longitude: 85.3123,
      accuracy_m: 0,
    })
    assert.isNull(movedPin(27.7, 89))
  })

  test('T-UI-067 a place name is one line: line breaks and control characters become spaces', ({
    assert,
  }) => {
    const named = searchedPin({ ...place, name: 'Civil\nMall\u0007', context: '' })
    assert.equal(named?.near, 'Civil Mall')
    assert.equal(roundPin({ ...named!, near: '  A\r\n\tchowk  ' }).near, 'A chowk')
    assert.notProperty(roundPin({ ...named!, near: ' \n ' }), 'near')
  })
})

test.group('T-UI-064 the pin on the map', () => {
  test('T-UI-064 a drag or a tap ends the wait of an arrow key before it, so the pin never goes back', ({
    assert,
  }) => {
    const map = readFileSync(
      join(import.meta.dirname, '../../../inertia/components/forms/location_map.tsx'),
      'utf8'
    ).replace(/\s+/g, ' ')
    assert.include(map, "marker.on('dragstart', () => clearTimeout(settle))")
    assert.match(map, /map\.on\('click', .+? clearTimeout\(settle\) marker\.setLatLng\(latlng\)/)
  })
})
