/*
 * What the seller's order page says when a courier booking failed (AC-J12-20; docs/08 §2.5
 * orders row; 04a §9.13; R1-S part 6c-ii): one line per reason the adapter gives
 * (`CourierErrorCode`, app/modules/logistics/providers/courier_provider.ts), each line the
 * seller can act on where there is something to do, and whether the next step is to book
 * again with corrected details or simply to try again. A null code means the courier did not
 * refuse it (staff failed a booking whose outcome was unknown); a code this list does not know
 * reads as a plain refusal. tests/unit/ui/courier_booking_failure.spec.ts holds every code of
 * the type, so a new code fails the type check until it has its line here.
 */
export const BOOKING_FAILURE_LINES = {
  invalid_branch: 'invalid_branch',
  invalid_phone: 'invalid_phone',
  invalid_cod_amount: 'invalid_cod_amount',
  invalid_name: 'invalid_name',
  invalid_address: 'invalid_address',
  invalid_request: 'refused',
  auth_failed: 'auth_failed',
  credentials_unavailable: 'credentials_unavailable',
  not_found: 'refused',
  rate_limited: 'unreachable',
  connection_failed: 'unreachable',
  timeout: 'unreachable',
  not_configured: 'unreachable',
  unexpected_response: 'courier_fault',
  courier_error: 'courier_fault',
} as const

export type BookingFailureLine =
  | (typeof BOOKING_FAILURE_LINES)[keyof typeof BOOKING_FAILURE_LINES]
  | 'not_refused'

// The lines whose cause is not in the booking's details: booking again as it was may work.
const RETRY_AS_IS: ReadonlySet<BookingFailureLine> = new Set([
  'unreachable',
  'courier_fault',
  'credentials_unavailable',
  'not_refused',
])

export function bookingFailureLine(code: string | null): BookingFailureLine {
  if (code === null) return 'not_refused'
  return Object.hasOwn(BOOKING_FAILURE_LINES, code)
    ? BOOKING_FAILURE_LINES[code as keyof typeof BOOKING_FAILURE_LINES]
    : 'refused'
}

// Whether the next step is to book again as it was (true) or with corrected details (false).
export function retryAsIs(line: BookingFailureLine): boolean {
  return RETRY_AS_IS.has(line)
}
