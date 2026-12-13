import { test } from '@japa/runner'
import { deliveryPlace } from '#modules/checkout/domain/delivery_place'

/*
 * T-CHK-021 (docs/05 §3.3): the place the delivery fee reads, built the same
 * way for a quote and for the order placed from it.
 */
const address = { districtCode: '306', localLevelName: 'Kathmandu', areaTole: 'Thamel' }
const pin = { latitude: 27.715, longitude: 85.312, accuracy_m: 14 }

test.group('T-CHK-021 the delivery place', () => {
  test('a pin and the place name it carries are used', ({ assert }) => {
    assert.deepEqual(deliveryPlace({ ...address, pin: { ...pin, near: 'Chhetrapati' } }), {
      districtCode: '306',
      localLevelName: 'Kathmandu',
      areaTole: 'Thamel, Chhetrapati',
      pin: { latitude: 27.715, longitude: 85.312 },
    })
  })

  test('a pin wider than 2 km does not choose a branch', ({ assert }) => {
    assert.isNull(deliveryPlace({ ...address, pin: { ...pin, accuracy_m: 2001 } }).pin)
    assert.isNotNull(deliveryPlace({ ...address, pin: { ...pin, accuracy_m: 2000 } }).pin)
    assert.isNull(deliveryPlace({ ...address, pin: null }).pin)
  })
})
