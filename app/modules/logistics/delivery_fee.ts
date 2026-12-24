import type { Logger } from '@adonisjs/core/logger'
import { setTimeout as sleep } from 'node:timers/promises'
import logger from '@adonisjs/core/services/logger'
import db from '@adonisjs/lucid/services/db'
import { runtime } from '#config/runtime'
import { ProviderCallInsideTransaction } from '#exceptions/programming_errors'
import { insideTransaction } from '#modules/platform/tx'
import { environmentServes } from '#modules/logistics/domain/logistics_environment'
import { courierAccountFrom } from '#modules/logistics/providers/courier_accounts'
import { courierProvider } from '#modules/logistics/providers/registry'
import { openPin } from '#modules/platform/crypto/location_pin_field'
import { LOOK_UP_MAX_M } from '#shared/location/fill'
import { assignedPickupBranches } from '#modules/logistics/actions/courier_calls'
import {
  destinationBranch,
  pickupBranch,
  type BranchCandidate,
  type DeliveryPlace,
} from '#modules/logistics/domain/branch_choice'

export type { DeliveryPlace }
import { offeredDistrictZones } from '#modules/logistics/queries'
import type {
  CourierAccount,
  CourierProvider,
  CourierRateRequest,
  CourierResult,
} from '#modules/logistics/providers/courier_provider'

/*
 * The delivery fee of one shop to one customer's place (docs/05 §3.3, R1-S part
 * 4d-ii; T-CHK-012). From the single-seller launch the fee is the courier's live rate,
 * and the shop's zone rate (`shop_shipping_rates`, A-27) is the fallback when
 * the courier gives no usable rate [Assumption A-61]. The quote and the order
 * placed from it call this function, so they price a shop the same way; the
 * fee is fixed at placement like every fee.
 *
 * The order of the checks:
 * 1. Coverage: no `shop_delivery_coverage` row means `not_covered`.
 * 2. Zone rate: the district's zone must be one the shipping editor offers
 *    (`offeredDistrictZones`) and the shop must have a rate for it, else
 *    `no_zone_rate`. The rate's estimate (`est_min_days`, `est_max_days`) is
 *    the estimate whichever source sets the fee.
 * 3. Courier rate, only where a booking could happen (the checks of
 *    `bookCourierShipment`): `vendor` mode, enabled, a default account that
 *    is `active`, on a provider that is not retired, in a `production`
 *    environment when the app runs in production, on an adapter that
 *    declares `rates`; a default pickup address; a pickup branch (one the
 *    courier assigns to the account, else one of the pickup district) and a
 *    destination branch for the customer's place (`branch_choice.ts`,
 *    T-CHK-021). The assigned branches are one more call when not cached, with
 *    the same 3-second limit. The rate is for the `Door2Door` service.
 * 4. Anything else, or a quote that fails in any way, is the zone rate.
 *
 * The courier call never runs inside a transaction (docs/03 §11.4): this
 * function opens none and reads on the default connection, and it throws
 * `ProviderCallInsideTransaction` at once, before any read or cache lookup,
 * when its caller holds one, so the mistake shows with a warm cache and with
 * a shop that has no account as well. That error is a bug and is never
 * turned into a fallback. It is a read, so it takes no locks and writes
 * nothing.
 *
 * Memory of this process, by (account, origin branch, destination branch,
 * service), so a quote and the order placed soon after it agree:
 * - A successful rate is kept for ten minutes (`COURIER_RATE_TTL_MS`).
 * - A failed quote is kept for 60 seconds (`COURIER_RATE_FAILURE_TTL_MS`),
 *   and in that time the zone rate answers without a call and without a new
 *   warning. While NCM flaps, the quote and the placement right after it
 *   still agree, and an outage does not make every call wait for the
 *   timeout.
 * - Calls that find the key cold at the same moment share one provider call.
 * The 3-second limit of the adapter covers the HTTP call only, not the
 * database reads before it.
 *
 * Logging: a fallback caused by a failed call is a warning with the shop ID
 * and the error code only, once per failure window. A fallback that follows
 * from the address or the shop's ordinary setup is logged at `debug` with its
 * reason; a shop that does not book on its own account (no settings, a mode
 * that is not `vendor`, disabled) is not logged at all, because every quote
 * of such a shop would add a line. No branch, address or credential reaches a
 * log (docs/09 §7, docs/07 §5). The lines go through the logger the caller
 * gives (`options.logger`), which is the request's, so they carry its request
 * ID (docs/09 §7.4 item 9); without one, through the module's own. A quote that
 * concurrent requests share for one route (the in-flight sharing above, A-66)
 * is made once, so its warning is logged once, with the first caller's logger
 * and request ID; and while the 60-second failure entry stands, the zone rate
 * answers that route without a call and no further warning is logged, until the
 * entry expires.
 */

export type DeliveryFee =
  | {
      available: true
      feeMinor: number
      source: 'courier_rate' | 'zone_rate'
      zoneCode: string
      estMinDays: number
      estMaxDays: number
    }
  | { available: false; reason: 'not_covered' | 'no_zone_rate' }

// The booking service the quote prices: NCM's door-to-door delivery (docs/05 §6.3).
const QUOTE_SERVICE = 'Door2Door'

export const COURIER_RATE_TTL_MS = 10 * 60_000
// How long a failed quote is remembered before the courier is asked again.
export const COURIER_RATE_FAILURE_TTL_MS = 60_000
const COURIER_RATE_CACHE_LIMIT = 1000

/*
 * Values by key, each for `ttlMs`: a courier rate in paisa, or the code of a
 * failed quote. The keys come from the courier's branch list, so the map is
 * small; the limit is a backstop that drops expired entries first and then
 * the oldest. `now` is a parameter so a test can move the clock.
 */
export class RateCache<V = number> {
  readonly #entries = new Map<string, { value: V; expiresAt: number }>()
  readonly #ttlMs: number
  readonly #limit: number

  constructor(ttlMs: number, limit = COURIER_RATE_CACHE_LIMIT) {
    this.#ttlMs = ttlMs
    this.#limit = limit
  }

  get(key: string, now = Date.now()): V | null {
    const entry = this.#entries.get(key)
    if (!entry) return null
    if (now >= entry.expiresAt) {
      this.#entries.delete(key)
      return null
    }
    return entry.value
  }

  set(key: string, value: V, now = Date.now()) {
    this.#entries.delete(key)
    if (this.#entries.size >= this.#limit) {
      for (const [other, entry] of this.#entries) {
        if (now >= entry.expiresAt) this.#entries.delete(other)
      }
      const oldest = this.#entries.keys().next()
      if (this.#entries.size >= this.#limit && !oldest.done) this.#entries.delete(oldest.value)
    }
    this.#entries.set(key, { value, expiresAt: now + this.#ttlMs })
  }

  clear() {
    this.#entries.clear()
  }
}

const rateCache = new RateCache(COURIER_RATE_TTL_MS)
const failureCache = new RateCache<string>(COURIER_RATE_FAILURE_TTL_MS)
// The quote being made for a key, so a call that finds the key cold meanwhile awaits it.
const inFlight = new Map<string, Promise<CourierResult<{ chargeMinor: number }>>>()

// Tests only: forgets every cached courier rate and every remembered failure.
export function resetDeliveryFeeCache() {
  assignedFailures.clear()
  assignedInFlight.clear()
  lastAssigned.clear()
  rateCache.clear()
  failureCache.clear()
  inFlight.clear()
}

// The branch names are trimmed as the adapter trims them, so one request has one key.
export function courierRateKey(accountId: string, request: CourierRateRequest) {
  return JSON.stringify([
    accountId,
    request.originBranchName.trim(),
    request.destinationBranchName.trim(),
    request.serviceCode,
  ])
}

type SkipReason =
  | 'no_vendor_account'
  | 'account_not_active'
  | 'provider_retired'
  | 'sandbox_account'
  | 'no_rate_capability'
  | 'no_pickup_address'
  | 'no_origin_branch'
  | 'no_destination_branch'

type QuotePlan =
  | { kind: 'skip'; reason: SkipReason }
  | {
      kind: 'quote'
      provider: CourierProvider
      account: CourierAccount
      request: CourierRateRequest
    }

const skip = (reason: SkipReason): QuotePlan => ({ kind: 'skip', reason })

async function activeBranchesOf(providerCode: string): Promise<BranchCandidate[]> {
  const rows = await db
    .from('logistics_branches')
    .where({ provider_code: providerCode, is_active: true })
    .select('name', 'district_code', 'covered_areas', 'latitude_microdeg', 'longitude_microdeg')
  return rows.map((row) => ({
    name: row.name,
    districtCode: row.district_code,
    coveredAreas: row.covered_areas,
    latitude: row.latitude_microdeg === null ? null : row.latitude_microdeg / 1_000_000,
    longitude: row.longitude_microdeg === null ? null : row.longitude_microdeg / 1_000_000,
  }))
}

// A buyer is waiting: the account's pickup branches get as long as a rate does.
const ASSIGNED_WAIT_MS = 3000
const assignedFailures = new RateCache<true>(COURIER_RATE_FAILURE_TTL_MS)
// The last list each account answered, used while the courier does not.
const lastAssigned = new Map<string, string[]>()
const assignedInFlight = new Map<string, Promise<string[] | null>>()

async function askAssigned(accountId: string, key: string): Promise<string[] | null> {
  try {
    const names = await Promise.race([
      assignedPickupBranches(accountId).catch(() => null),
      sleep(ASSIGNED_WAIT_MS, null, { ref: false }),
    ])
    if (names === null) {
      assignedFailures.set(key, true)
      return lastAssigned.get(key) ?? null
    }
    lastAssigned.set(key, names)
    return names
  } finally {
    assignedInFlight.delete(key)
  }
}

/*
 * The pickup branches the courier assigns to the account (cached by
 * `assignedPickupBranches`). A call that fails or takes too long is remembered
 * like a failed quote, and the last list answered stands in, so a quote and
 * the order placed from it keep one pickup branch; with none ever answered the
 * pickup district chooses. Callers that find no answer share one call.
 */
async function assignedQuickly(accountId: string, version: number): Promise<string[] | null> {
  // By version: after a new token, the old account's list no longer stands in.
  const key = `${accountId}:${version}`
  if (assignedFailures.get(key)) return lastAssigned.get(key) ?? null
  let pending = assignedInFlight.get(key)
  if (!pending) {
    pending = askAssigned(accountId, key)
    assignedInFlight.set(key, pending)
  }
  return pending
}

// Whether the shop can be quoted by its courier, and between which branches.
async function planQuote(shopId: string, place: DeliveryPlace): Promise<QuotePlan> {
  const settings = await db.from('shop_logistics_settings').where('shop_id', shopId).first()
  if (
    !settings ||
    settings.fulfillment_mode !== 'vendor' ||
    !settings.is_enabled ||
    !settings.default_account_id
  ) {
    return skip('no_vendor_account')
  }
  const account = await db
    .from('logistics_accounts')
    .where({ id: settings.default_account_id, owner_type: 'shop', shop_id: shopId })
    .select('id', 'provider_code', 'environment', 'credentials_enc', 'status', 'version')
    .first()
  if (!account || account.status !== 'active') return skip('account_not_active')
  // Where a booking could not happen, a quote would promise a courier the shop cannot use.
  const providerRow = await db
    .from('logistics_providers')
    .where('code', account.provider_code)
    .select('is_active')
    .first()
  if (!providerRow?.is_active) return skip('provider_retired')
  if (!environmentServes(account.environment, runtime.appEnv)) return skip('sandbox_account')
  const provider = courierProvider(account.provider_code)
  if (!provider?.capabilities.rates) return skip('no_rate_capability')

  // The district and the pin; no other encrypted column of the address is read.
  const pickup = await db
    .from('shop_addresses')
    .where({ shop_id: shopId, purpose: 'pickup', is_default: true })
    .whereNull('archived_at')
    .select('district_code', 'location_pin_enc')
    .first()
  if (!pickup) return skip('no_pickup_address')
  const branches = await activeBranchesOf(account.provider_code)
  const pin = openPin(pickup.location_pin_enc, 'shop_addresses.location_pin_enc')
  const origin = pickupBranch(
    branches,
    await assignedQuickly(account.id, account.version),
    pickup.district_code,
    // As for the customer's pin, one wider than 2 km does not choose.
    pin && pin.accuracy_m <= LOOK_UP_MAX_M ? pin : null
  )
  if (origin === null) return skip('no_origin_branch')
  const destination = destinationBranch(branches, place, origin.name)
  if (destination === null) return skip('no_destination_branch')

  return {
    kind: 'quote',
    provider,
    account: courierAccountFrom({
      id: account.id,
      environment: account.environment,
      credentialsEnc: account.credentials_enc,
    }),
    request: {
      originBranchName: origin.name,
      destinationBranchName: destination.name,
      serviceCode: QUOTE_SERVICE,
    },
  }
}

// The adapter's answer; a thrown error is a failed quote too, except a call inside a transaction.
async function quote(
  plan: Extract<QuotePlan, { kind: 'quote' }>
): Promise<CourierResult<{ chargeMinor: number }>> {
  let result: CourierResult<{ chargeMinor: number }>
  try {
    result = await plan.provider.quoteRate(plan.account, plan.request)
  } catch (error) {
    if (error instanceof ProviderCallInsideTransaction) throw error
    return failed('courier_error')
  }
  // The charge becomes the customer's fee: only a positive whole number of paisa is believed.
  if (
    result.ok &&
    (!Number.isSafeInteger(result.value.chargeMinor) || result.value.chargeMinor <= 0)
  ) {
    return failed('unexpected_response')
  }
  return result
}

function failed(code: 'courier_error' | 'unexpected_response'): CourierResult<never> {
  return { ok: false, error: { code, httpStatus: null, fields: [], retryable: false } }
}

/*
 * One provider call for a key, remembered when it ends: a rate in the cache, a
 * failure in the failure cache and in one warning (the shop ID and the code
 * only). The key leaves `inFlight` after the memory is written, so a caller
 * that comes in finds one or the other.
 */
async function quoteAndRemember(
  key: string,
  shopId: string,
  plan: Extract<QuotePlan, { kind: 'quote' }>,
  log: Logger
): Promise<CourierResult<{ chargeMinor: number }>> {
  try {
    const result = await quote(plan)
    if (result.ok) {
      rateCache.set(key, result.value.chargeMinor)
    } else {
      failureCache.set(key, result.error.code)
      log.warn(
        { event: 'logistics.rate_quote_failed', shop_id: shopId, code: result.error.code },
        'courier rate quote failed, the zone rate applies'
      )
    }
    return result
  } finally {
    inFlight.delete(key)
  }
}

// The courier's rate in paisa, or null when the zone rate applies.
async function courierRate(
  shopId: string,
  place: DeliveryPlace,
  log: Logger
): Promise<number | null> {
  const plan = await planQuote(shopId, place)
  if (plan.kind === 'skip') {
    if (plan.reason !== 'no_vendor_account') {
      log.debug(
        { event: 'logistics.rate_quote_skipped', shop_id: shopId, reason: plan.reason },
        'no courier rate for this shop, the zone rate applies'
      )
    }
    return null
  }

  const key = courierRateKey(plan.account.id, plan.request)
  const cached = rateCache.get(key)
  if (cached !== null) return cached
  if (failureCache.get(key) !== null) return null

  let pending = inFlight.get(key)
  if (!pending) {
    pending = quoteAndRemember(key, shopId, plan, log)
    inFlight.set(key, pending)
  }
  const result = await pending
  return result.ok ? result.value.chargeMinor : null
}

export async function deliveryFee(
  shopId: string,
  place: DeliveryPlace,
  options: { logger?: Logger } = {}
): Promise<DeliveryFee> {
  const { districtCode } = place
  // First of all: a caller inside a transaction is a bug whatever the cache or the shop holds.
  if (insideTransaction()) {
    throw new ProviderCallInsideTransaction('logistics', 'deliveryFee')
  }
  const coverage = await db
    .from('shop_delivery_coverage')
    .where({ shop_id: shopId, district_code: districtCode })
    .select('district_code')
    .first()
  if (!coverage) return { available: false, reason: 'not_covered' }

  const zones = await offeredDistrictZones([districtCode])
  const zoneCode = zones.get(districtCode)
  const rate = zoneCode
    ? await db
        .from('shop_shipping_rates')
        .where({ shop_id: shopId, zone_code: zoneCode })
        .select('fee_minor', 'est_min_days', 'est_max_days')
        .first()
    : null
  if (!zoneCode || !rate) return { available: false, reason: 'no_zone_rate' }

  const zone = { zoneCode, estMinDays: rate.est_min_days, estMaxDays: rate.est_max_days }
  const courier = await courierRate(shopId, place, options.logger ?? logger)
  return courier === null
    ? { available: true, feeMinor: rate.fee_minor, source: 'zone_rate', ...zone }
    : { available: true, feeMinor: courier, source: 'courier_rate', ...zone }
}
