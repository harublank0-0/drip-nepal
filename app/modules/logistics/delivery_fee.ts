import logger from '@adonisjs/core/services/logger'
import db from '@adonisjs/lucid/services/db'
import { ProviderCallInsideTransaction } from '#exceptions/programming_errors'
import { courierAccountFrom } from '#modules/logistics/providers/courier_accounts'
import { courierProvider } from '#modules/logistics/providers/registry'
import { offeredDistrictZones } from '#modules/logistics/queries'
import type {
  CourierAccount,
  CourierProvider,
  CourierRateRequest,
  CourierResult,
} from '#modules/logistics/providers/courier_provider'

/*
 * The delivery fee of one shop to one district (docs/05 §3.3, R1-S part 4d-ii;
 * T-CHK-012). From the single-seller launch the fee is the courier's live rate,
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
 * 3. Courier rate, when the shop books on its own account: `vendor` mode,
 *    enabled, a default account that is `active` on an adapter that declares
 *    `rates`, a default pickup address, and a branch of the courier in the
 *    pickup district and in the destination district. Several branches in one
 *    district: the first by name. The call is for the `Door2Door` service.
 * 4. Anything else, or a quote that fails in any way, is the zone rate.
 *
 * The courier call never runs inside a transaction (docs/03 §11.4): this
 * function opens none and reads on the default connection, so a caller that
 * holds a transaction gets `ProviderCallInsideTransaction` from the adapter.
 * That error is a bug and is not turned into a fallback. It is a read, so it
 * takes no locks and writes nothing.
 *
 * A successful rate is kept in this process for ten minutes, by (account,
 * origin branch, destination branch, service), so a quote and the order
 * placed soon after it see one fee. A failure is never kept.
 *
 * Logging: a fallback caused by a failed call is a warning with the shop ID
 * and the error code only. A fallback caused by a gap in the setup is logged
 * at `info` with the reason; an ordinary configuration (no account of the
 * shop's own, or a mode that is not `vendor`) is not logged, because every
 * quote of such a shop would add a line. No branch, address or credential
 * reaches a log (docs/09 §7, docs/07 §5).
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
const COURIER_RATE_CACHE_LIMIT = 1000

/*
 * A successful courier rate by key, each for `ttlMs`. The keys come from the
 * courier's branch list, so the map is small; the limit is a backstop that
 * drops expired entries first and then the oldest. `now` is a parameter so a
 * test can move the clock.
 */
export class RateCache {
  readonly #entries = new Map<string, { chargeMinor: number; expiresAt: number }>()
  readonly #ttlMs: number
  readonly #limit: number

  constructor(ttlMs: number, limit = COURIER_RATE_CACHE_LIMIT) {
    this.#ttlMs = ttlMs
    this.#limit = limit
  }

  get(key: string, now = Date.now()): number | null {
    const entry = this.#entries.get(key)
    if (!entry) return null
    if (now >= entry.expiresAt) {
      this.#entries.delete(key)
      return null
    }
    return entry.chargeMinor
  }

  set(key: string, chargeMinor: number, now = Date.now()) {
    this.#entries.delete(key)
    if (this.#entries.size >= this.#limit) {
      for (const [other, entry] of this.#entries) {
        if (now >= entry.expiresAt) this.#entries.delete(other)
      }
      const oldest = this.#entries.keys().next()
      if (this.#entries.size >= this.#limit && !oldest.done) this.#entries.delete(oldest.value)
    }
    this.#entries.set(key, { chargeMinor, expiresAt: now + this.#ttlMs })
  }

  clear() {
    this.#entries.clear()
  }
}

const rateCache = new RateCache(COURIER_RATE_TTL_MS)

// Tests only: forgets every cached courier rate.
export function resetDeliveryFeeCache() {
  rateCache.clear()
}

/*
 * The first of the branch names by name, in plain code-unit order, so the pick
 * does not depend on the database's collation; null when there are none.
 */
export function firstBranchByName(names: readonly string[]): string | null {
  let first: string | null = null
  for (const name of names) {
    if (first === null || name < first) first = name
  }
  return first
}

function cacheKey(accountId: string, request: CourierRateRequest) {
  return JSON.stringify([
    accountId,
    request.originBranchName,
    request.destinationBranchName,
    request.serviceCode,
  ])
}

type SkipReason =
  | 'no_vendor_account'
  | 'account_not_active'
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

async function branchNameIn(providerCode: string, districtCode: string) {
  const rows: { name: string }[] = await db
    .from('logistics_branches')
    .where({ provider_code: providerCode, district_code: districtCode, is_active: true })
    .select('name')
  return firstBranchByName(rows.map((row) => row.name))
}

// Whether the shop can be quoted by its courier, and between which branches.
async function planQuote(shopId: string, destinationDistrict: string): Promise<QuotePlan> {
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
    .select('id', 'provider_code', 'environment', 'credentials_enc', 'status')
    .first()
  if (!account || account.status !== 'active') return skip('account_not_active')
  const provider = courierProvider(account.provider_code)
  if (!provider?.capabilities.rates) return skip('no_rate_capability')

  // The district only: the address's encrypted columns are not read.
  const pickup = await db
    .from('shop_addresses')
    .where({ shop_id: shopId, purpose: 'pickup', is_default: true })
    .whereNull('archived_at')
    .select('district_code')
    .first()
  if (!pickup) return skip('no_pickup_address')
  const origin = await branchNameIn(account.provider_code, pickup.district_code)
  if (origin === null) return skip('no_origin_branch')
  const destination = await branchNameIn(account.provider_code, destinationDistrict)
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
      originBranchName: origin,
      destinationBranchName: destination,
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

// The courier's rate in paisa, or null when the zone rate applies.
async function courierRate(shopId: string, destinationDistrict: string): Promise<number | null> {
  const plan = await planQuote(shopId, destinationDistrict)
  if (plan.kind === 'skip') {
    if (plan.reason !== 'no_vendor_account') {
      logger.info(
        { event: 'logistics.rate_quote_skipped', shop_id: shopId, reason: plan.reason },
        'no courier rate for this shop, the zone rate applies'
      )
    }
    return null
  }

  const key = cacheKey(plan.account.id, plan.request)
  const cached = rateCache.get(key)
  if (cached !== null) return cached

  const result = await quote(plan)
  if (!result.ok) {
    logger.warn(
      { event: 'logistics.rate_quote_failed', shop_id: shopId, code: result.error.code },
      'courier rate quote failed, the zone rate applies'
    )
    return null
  }
  rateCache.set(key, result.value.chargeMinor)
  return result.value.chargeMinor
}

export async function deliveryFee(shopId: string, districtCode: string): Promise<DeliveryFee> {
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
  const courier = await courierRate(shopId, districtCode)
  return courier === null
    ? { available: true, feeMinor: rate.fee_minor, source: 'zone_rate', ...zone }
    : { available: true, feeMinor: courier, source: 'courier_rate', ...zone }
}
