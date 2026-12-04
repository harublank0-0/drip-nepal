import { test } from '@japa/runner'
import type { CourierErrorCode } from '#modules/logistics/providers/courier_provider'
import {
  BOOKING_FAILURE_LINES,
  bookingFailureLine,
  retryAsIs,
} from '#shared/ui/courier_booking_failure'

/*
 * T-UI-035 (docs/10 §6; R1-S part 6c-ii; AC-J12-20): the order page says why a courier booking
 * failed for every reason the adapter gives. `EVERY_CODE` must list each `CourierErrorCode`
 * (the type check fails otherwise), so a new code needs its line before it ships.
 */
const EVERY_CODE: Record<CourierErrorCode, true> = {
  invalid_branch: true,
  invalid_phone: true,
  invalid_cod_amount: true,
  invalid_name: true,
  invalid_address: true,
  invalid_request: true,
  auth_failed: true,
  credentials_unavailable: true,
  not_found: true,
  rate_limited: true,
  connection_failed: true,
  timeout: true,
  not_configured: true,
  unexpected_response: true,
  courier_error: true,
}

test.group('T-UI-035 why a courier booking failed', () => {
  test('T-UI-035 every adapter reason has its line', ({ assert }) => {
    assert.sameMembers(Object.keys(BOOKING_FAILURE_LINES), Object.keys(EVERY_CODE))
  })

  test('T-UI-035 the reasons a seller can act on have their own lines', ({ assert }) => {
    for (const code of [
      'invalid_branch',
      'invalid_phone',
      'invalid_cod_amount',
      'invalid_name',
      'invalid_address',
      'auth_failed',
      'credentials_unavailable',
    ]) {
      assert.equal(bookingFailureLine(code), code)
    }
  })

  test('T-UI-035 a booking staff failed is not called a refusal, and an unknown code is a plain refusal', ({
    assert,
  }) => {
    assert.equal(bookingFailureLine(null), 'not_refused')
    assert.equal(bookingFailureLine('something_new'), 'refused')
  })

  test('T-UI-035 only a cause outside the booking details says to book again as it was', ({
    assert,
  }) => {
    assert.isTrue(retryAsIs(bookingFailureLine('timeout')))
    assert.isTrue(retryAsIs(bookingFailureLine('credentials_unavailable')))
    assert.isTrue(retryAsIs(bookingFailureLine(null)))
    assert.isTrue(retryAsIs(bookingFailureLine('courier_error')))
    assert.isTrue(retryAsIs(bookingFailureLine('unexpected_response')))
    assert.isFalse(retryAsIs(bookingFailureLine('invalid_phone')))
    assert.isFalse(retryAsIs(bookingFailureLine('invalid_request')))
  })
})
