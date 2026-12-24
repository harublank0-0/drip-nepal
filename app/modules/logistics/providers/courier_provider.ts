import type { CourierCapabilities } from '#modules/logistics/domain/courier_capability'
import type { LogisticsEnvironment } from '#modules/logistics/domain/logistics_environment'

/*
 * The `CourierProvider` port (ADR-0019 decision 6, Proposed until VX-16).
 * Every courier call goes through it, outside any database transaction
 * (docs/03 §11.4). An adapter never logs, and never puts in an error, a
 * credential or a recipient's name, phone number or address (docs/07 §5,
 * T-FUL-109). What the callers do with the answers is docs/05 §6.3 and the
 * tables of docs/04a §9.12 to §9.14.
 */

/*
 * A courier account as the adapter sees it. The credentials are read only
 * when a call needs them: in M6 the resolver decrypts
 * `logistics_accounts.credentials_enc` in the worker (docs/04a §9.9).
 */
export interface CourierAccount {
  id: string
  environment: LogisticsEnvironment
  credentials: () => Promise<{ token: string }>
}

/*
 * What a booking sends. Amounts are paisa (ADR-0007) and phone numbers E.164
 * (docs/04 §2.8), as the order holds them; the adapter turns both into the
 * courier's format. The recipient fields are personal data: they go to the
 * courier and nowhere else.
 */
export interface CourierBookingRequest {
  merchantReference: string
  serviceCode: string
  codAmountMinor: number
  originBranchName: string | null
  destinationBranchName: string | null
  recipient: {
    name: string
    phone: string
    secondaryPhone: string | null
    address: string
  }
  packageDescription: string | null
  instructions: string | null
  weightGrams: number | null
}

/*
 * The adapter's normalised reasons (`shipment_booking_attempts.error_code`,
 * docs/04a §9.13).
 */
export type CourierErrorCode =
  | 'invalid_branch'
  | 'invalid_phone'
  | 'invalid_cod_amount'
  | 'invalid_name'
  | 'invalid_address'
  | 'invalid_request'
  | 'auth_failed'
  | 'credentials_unavailable'
  | 'not_found'
  | 'rate_limited'
  | 'connection_failed'
  | 'timeout'
  | 'not_configured'
  | 'unexpected_response'
  | 'courier_error'

export interface CourierError {
  code: CourierErrorCode
  httpStatus: number | null
  /*
   * The request fields a field error named (`shipment_booking_attempts.error_fields`).
   * Never the courier's message, which may repeat a value DripNepal sent (docs/04a §9.13).
   */
  fields: string[]
  // True when the request certainly did not reach the courier, or was refused before any effect.
  retryable: boolean
}

/*
 * The three outcomes of `shipment_booking_attempts.outcome` (docs/04a
 * §9.13) after the call: `refused` is a definite no, `unknown` may have
 * created a booking and is never retried by itself (docs/05 §6.3).
 */
export type CourierBookingOutcome =
  | { outcome: 'succeeded'; externalShipmentId: string }
  | { outcome: 'refused'; error: CourierError }
  | { outcome: 'unknown'; error: CourierError }

export type CourierResult<T> = { ok: true; value: T } | { ok: false; error: CourierError }

// One status reading of a parcel, from a poll, a lookup or a callback.
export interface CourierStatusReading {
  externalShipmentId: string
  rawEvent: string | null
  rawStatus: string
  occurredAt: Date | null
}

export interface CourierParcelDetail {
  externalShipmentId: string
  codAmountMinor: number | null
  deliveryChargeMinor: number | null
  lastStatus: string | null
  paymentStatus: string | null
  // NCM's `vendor_return` flag, when the courier sends it [Verify-external VX-16].
  returnedToVendor: boolean | null
}

export interface CourierBulkStatuses {
  statuses: Map<string, string>
  // IDs the courier gave no status for; flagged for a person, never marked healthy.
  unanswered: string[]
}

/*
 * What a rate quote asks (docs/05 §3.3, A-61): the delivery charge between two
 * branches for one service. Branches go by name, the courier's own key.
 */
export interface CourierRateRequest {
  originBranchName: string
  destinationBranchName: string
  serviceCode: string
}

export interface CourierBranch {
  name: string
  externalBranchId: string | null
  code: string | null
  courierDistrict: string | null
  coveredAreas: string | null
  phone: string | null
  // Where the branch is, when the courier says and it is inside Nepal.
  latitude: number | null
  longitude: number | null
}

/*
 * A parsed callback body. `events` has one entry per parcel; `payload` is
 * the redacted copy for `courier_events.payload` (docs/04a §9.14).
 */
export type CourierCallback =
  | { kind: 'test' }
  | { kind: 'ignored'; reason: string }
  | { kind: 'invalid' }
  | {
      kind: 'events'
      events: (CourierStatusReading & { payload: Record<string, string> })[]
    }

// How asking the courier's staff to cancel a parcel ended (docs/05 §6.3, "Without `cancellation`").
export type CourierCancellationOutcome =
  | { outcome: 'succeeded' }
  | { outcome: 'refused'; error: CourierError }
  | { outcome: 'unknown'; error: CourierError }

export interface CourierProvider {
  readonly code: string
  readonly capabilities: CourierCapabilities

  book(account: CourierAccount, request: CourierBookingRequest): Promise<CourierBookingOutcome>
  /*
   * For a courier without the `cancellation` capability: asks its staff to
   * cancel the parcel, in the way they read (NCM: a comment on the order).
   * Asking twice for the same request (`since`) writes once. It cancels nothing.
   */
  requestCancellation(
    account: CourierAccount,
    externalShipmentId: string,
    since: Date
  ): Promise<CourierCancellationOutcome>
  getParcel(
    account: CourierAccount,
    externalShipmentId: string
  ): Promise<CourierResult<CourierParcelDetail>>
  getStatusHistory(
    account: CourierAccount,
    externalShipmentId: string
  ): Promise<CourierResult<CourierStatusReading[]>>
  getStatuses(
    account: CourierAccount,
    externalShipmentIds: string[]
  ): Promise<CourierResult<CourierBulkStatuses>>
  listBranches(account: CourierAccount): Promise<CourierResult<CourierBranch[]>>
  listAssignedBranches(account: CourierAccount): Promise<CourierResult<string[]>>
  /*
   * The delivery charge in paisa, for the `rates` capability. A quote that
   * gives no usable charge (an error, an unreadable body, zero) is an error
   * result, never a free delivery; the caller then falls back (A-61).
   */
  quoteRate(
    account: CourierAccount,
    request: CourierRateRequest
  ): Promise<CourierResult<{ chargeMinor: number }>>
  // Pure: reads a callback body; trusts nothing in it (docs/05 §6.3, `signed_callback`).
  parseCallback(rawBody: string): CourierCallback
}
