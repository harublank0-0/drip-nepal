import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import logger from '@adonisjs/core/services/logger'
import db from '@adonisjs/lucid/services/db'
import { ProviderCallInsideTransaction } from '#exceptions/programming_errors'
import {
  COURIER_RATE_FAILURE_TTL_MS,
  COURIER_RATE_TTL_MS,
  RateCache,
  courierRateKey,
  deliveryFee,
  resetDeliveryFeeCache,
  type DeliveryFee,
  type DeliveryPlace,
} from '#modules/logistics/delivery_fee'
import { swapCourierProvider } from '#modules/logistics/providers/registry'
import { clearAssignedBranchCache } from '#modules/logistics/actions/courier_calls'
import type {
  CourierErrorCode,
  CourierRateRequest,
  CourierResult,
} from '#modules/logistics/providers/courier_provider'
import { encryptField } from '#modules/platform/crypto/field_encrypter'
import { sealPin } from '#modules/platform/crypto/location_pin_field'
import { withTx } from '#modules/platform/tx'
import {
  NCM_TOKEN,
  activeShop,
  fakeCourier,
  insertNcmAccount,
  type FakeCourier,
} from '#tests/support/courier'
import { captureLogs } from '#tests/support/logs'
import { next } from '#tests/support/schema_rows'

/*
 * T-CHK-012 (new): the delivery fee of a shop to a district (docs/05 §3.3,
 * A-61; R1-S part 4d-ii). The courier's live rate when the shop books on its
 * own active account, between a branch of its pickup district and a branch of
 * the address's district; the shop's zone rate otherwise, and when the call
 * gives no usable charge. The courier is the scripted fake of
 * tests/support/courier.ts, so nothing leaves the process.
 *
 * The branches sit in districts no other test commits a branch to (the
 * concurrency suite keeps TINKUNE in Kathmandu): the shop picks up in
 * Bhaktapur and delivers to Kaski, which is in `outside_valley`.
 */

const PICKUP_DISTRICT = '307'
const DESTINATION = '405'
const DECOY_DISTRICT = '308'
const ZONE = 'outside_valley'
const OTHER_ZONE = 'ktm_valley'
const ZONE_FEE = 9000
const COURIER_FEE = 15050
const ESTIMATE = { estMinDays: 2, estMaxDays: 5 }

type Options = {
  settings?: 'vendor' | 'platform' | 'none'
  enabled?: boolean
  accountStatus?: 'active' | 'suspended'
  accountProvider?: 'ncm' | 'test_courier' | 'test_retired'
  accountEnvironment?: 'sandbox' | 'production'
  pickup?: 'default' | 'none' | 'not_default' | 'return_only'
  originBranches?: string[]
  destinationBranches?: string[]
  inactiveDestination?: boolean
  covered?: boolean
  rated?: boolean
  // Another world's branches, shared instead of new ones (a second shop on the same courier).
  branchesOf?: World
}

type World = {
  shopId: string
  accountId: string
  origin: string[]
  destination: string[]
  // The branch of another district (308), which a test may use as a second destination.
  decoy: string
}

// A branch with a name that cannot collide with another test's; the prefix sets the order.
async function insertBranch(
  prefix: string,
  districtCode: string | null,
  values: { provider?: string; active?: boolean } = {}
) {
  const name = `${prefix} ${next()}`
  await db.table('logistics_branches').insert({
    provider_code: values.provider ?? 'ncm',
    name,
    district_code: districtCode,
    is_active: values.active ?? true,
  })
  return name
}

async function insertPickup(shopId: string, values: Record<string, unknown>) {
  const level = await db
    .from('local_levels')
    .where('district_code', PICKUP_DISTRICT)
    .orderBy('code')
    .firstOrFail()
  const district = await db.from('districts').where('code', PICKUP_DISTRICT).firstOrFail()
  await db.table('shop_addresses').insert({
    shop_id: shopId,
    purpose: 'pickup',
    contact_name: 'Ram Thapa',
    contact_phone_enc: encryptField('9812345678', 'shop_addresses.contact_phone_enc'),
    province_code: district.province_code,
    district_code: PICKUP_DISTRICT,
    local_level_code: level.code,
    ward_no: 1,
    area_tole_enc: encryptField('Thamel', 'shop_addresses.area_tole_enc'),
    ...values,
  })
}

async function insertPlatformAccount(shopId: string) {
  const [row] = await db
    .table('logistics_accounts')
    .insert({
      provider_code: 'ncm',
      owner_type: 'platform',
      shop_id: null,
      name: `DripNepal NCM ${next()}`,
      environment: 'sandbox',
      credentials_enc: encryptField(
        JSON.stringify({ token: NCM_TOKEN }),
        'logistics_accounts.credentials_enc'
      ),
      status: 'active',
      verified_at: db.raw('now()'),
    })
    .returning('id')
  await db.table('logistics_account_shops').insert({
    account_id: row.id,
    shop_id: shopId,
    account_owner_type: 'platform',
    owner_shop_id: null,
  })
  return row.id as string
}

/*
 * A shop that is covered and rated for Kaski, books on its own active NCM
 * account in `vendor` mode, has a default pickup address in Bhaktapur, and has
 * branches in Bhaktapur and Kaski. Decoys that sort first and must never be
 * picked: a branch of another district, and one of another courier in Kaski.
 * `options` takes one of those away, or breaks it.
 */
async function world(options: Options = {}): Promise<World> {
  const { shopId } = await activeShop()
  const accountProvider = options.accountProvider ?? 'ncm'
  await db
    .table('logistics_providers')
    .insert([
      { code: 'test_courier', name: 'Test Courier' },
      { code: 'test_retired', name: 'Retired Courier', is_active: false },
    ])
    .onConflict('code')
    .ignore()
  const accountId = await insertNcmAccount(shopId, {
    provider_code: accountProvider,
    status: options.accountStatus ?? 'active',
    environment: options.accountEnvironment ?? 'sandbox',
  })

  const settings = options.settings ?? 'vendor'
  if (settings === 'vendor') {
    await db.table('shop_logistics_settings').insert({
      shop_id: shopId,
      fulfillment_mode: 'vendor',
      default_account_id: accountId,
      default_account_owner_type: 'shop',
      is_enabled: options.enabled ?? true,
    })
  } else if (settings === 'platform') {
    await db.table('shop_logistics_settings').insert({
      shop_id: shopId,
      fulfillment_mode: 'platform',
      default_account_id: await insertPlatformAccount(shopId),
      default_account_owner_type: 'platform',
    })
  }

  const pickup = options.pickup ?? 'default'
  if (pickup === 'default') await insertPickup(shopId, { is_default: true })
  if (pickup === 'not_default') await insertPickup(shopId, { is_default: false })
  if (pickup === 'return_only') await insertPickup(shopId, { purpose: 'return', is_default: true })

  let origin: string[]
  let destination: string[]
  let decoy: string
  if (options.branchesOf) {
    origin = options.branchesOf.origin
    destination = options.branchesOf.destination
    decoy = options.branchesOf.decoy
  } else {
    origin = []
    for (const prefix of options.originBranches ?? ['ORIGIN']) {
      origin.push(await insertBranch(prefix, PICKUP_DISTRICT))
    }
    destination = []
    for (const prefix of options.destinationBranches ?? ['DESTINATION']) {
      destination.push(await insertBranch(prefix, DESTINATION))
    }
    if (options.inactiveDestination) {
      await insertBranch('AAA INACTIVE', DESTINATION, { active: false })
    }
    decoy = await insertBranch('AAA DECOY', DECOY_DISTRICT)
    await insertBranch('AAA OTHER COURIER', DESTINATION, { provider: 'test_courier' })
  }

  if (options.covered !== false) {
    await db.table('shop_delivery_coverage').insert({ shop_id: shopId, district_code: DESTINATION })
  }
  await db.table('shop_shipping_rates').insert({
    shop_id: shopId,
    zone_code: options.rated === false ? OTHER_ZONE : ZONE,
    fee_minor: ZONE_FEE,
    est_min_days: ESTIMATE.estMinDays,
    est_max_days: ESTIMATE.estMaxDays,
  })
  return { shopId, accountId, origin, destination, decoy }
}

const zoneFee = {
  available: true,
  feeMinor: ZONE_FEE,
  source: 'zone_rate',
  zoneCode: ZONE,
  ...ESTIMATE,
} satisfies DeliveryFee
const courierFee = {
  available: true,
  feeMinor: COURIER_FEE,
  source: 'courier_rate',
  zoneCode: ZONE,
  ...ESTIMATE,
} satisfies DeliveryFee

// The customer's place: a district, and what of the address a test gives.
const to = (districtCode: string, values: Partial<DeliveryPlace> = {}): DeliveryPlace => ({
  districtCode,
  localLevelName: null,
  areaTole: null,
  pin: null,
  ...values,
})

const failure = (code: CourierErrorCode): CourierResult<{ chargeMinor: number }> => ({
  ok: false,
  error: { code, httpStatus: null, fields: [], retryable: false },
})

// Runs `run` as the production app would: `app.inProduction` is a getter, so an own property shadows it.
async function inProductionMode<T>(run: () => Promise<T>): Promise<T> {
  Object.defineProperty(app, 'inProduction', { configurable: true, get: () => true })
  try {
    return await run()
  } finally {
    Reflect.deleteProperty(app, 'inProduction')
  }
}

// Moves the clock forward while `run` runs, as time passing would.
async function afterMs<T>(milliseconds: number, run: () => Promise<T>): Promise<T> {
  const real = Date.now
  Date.now = () => real() + milliseconds
  try {
    return await run()
  } finally {
    Date.now = real
  }
}

// Holds every provider quote until `release`, and says when the first one has arrived.
function holdQuotes(courier: FakeCourier) {
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  let arrive!: () => void
  const arrived = new Promise<void>((resolve) => {
    arrive = resolve
  })
  courier.script.beforeRate = () => {
    arrive()
    return gate
  }
  return { arrived, release }
}

/*
 * Gives a second caller a bounded time to reach the route while the first
 * call is held: a second provider call, which sharing must prevent, would
 * show in `quotes()` by then. A slower second caller can only make the test
 * pass without proving the sharing, never fail it.
 */
async function secondCallerSettles(quotes: () => unknown[]) {
  for (let round = 0; round < 40 && quotes().length < 2; round++) {
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

test.group('T-CHK-012 delivery fee: the courier rate and the zone-rate fallback', (group) => {
  let courier: FakeCourier
  group.each.setup(() => {
    courier = fakeCourier()
    // No assigned branch by default: the pickup district chooses (TINKUNE may exist from another suite).
    courier.script.assigned = []
    resetDeliveryFeeCache()
    return () => {
      courier.restore()
      resetDeliveryFeeCache()
    }
  })

  const quotes = () => courier.calls.filter((call) => call.method === 'quoteRate')

  test('T-CHK-021 with no assigned branch in the pickup district, the one nearest the pickup pin is used', async ({
    assert,
  }) => {
    const shop = await world()
    const far = await insertBranch('AAA FAR', DECOY_DISTRICT)
    const near = await insertBranch('ZZZ NEAR', DECOY_DISTRICT)
    await db.from('logistics_branches').where('name', far).update({
      latitude_microdeg: 28_200_000,
      longitude_microdeg: 83_990_000,
    })
    await db.from('logistics_branches').where('name', near).update({
      latitude_microdeg: 27_690_000,
      longitude_microdeg: 85_350_000,
    })
    await db
      .from('shop_addresses')
      .where({ shop_id: shop.shopId, purpose: 'pickup' })
      .update({
        location_pin_enc: sealPin(
          { latitude: 27.69, longitude: 85.35, accuracy_m: 20 },
          'shop_addresses.location_pin_enc'
        ),
      })
    courier.script.assigned = [far, near]

    await deliveryFee(shop.shopId, to(DESTINATION))
    assert.equal((quotes()[0].args as { originBranchName: string }).originBranchName, near)
  })

  test('T-CHK-021 the assigned pickup branch is used, and its last list stands in when the courier stops answering', async ({
    assert,
  }) => {
    const shop = await world({ originBranches: ['AAA LOCAL', 'ZZZ ASSIGNED'] })
    courier.script.assigned = [shop.origin[1]]
    const origins = () =>
      quotes().map((call) => (call.args as { originBranchName: string }).originBranchName)
    const listCalls = () =>
      courier.calls.filter((call) => call.method === 'listAssignedBranches').length
    await deliveryFee(shop.shopId, to(DESTINATION))

    // Later the list and the rate have expired and the courier does not answer the list.
    courier.script.assignedError = 'timeout'
    clearAssignedBranchCache()
    await afterMs(COURIER_RATE_TTL_MS + 1, () => deliveryFee(shop.shopId, to(DESTINATION)))
    await afterMs(COURIER_RATE_TTL_MS + 2, () => deliveryFee(shop.shopId, to(DESTINATION)))

    assert.deepEqual(origins(), [shop.origin[1], shop.origin[1]])
    // Once answered and once failed; the failure is remembered for a minute.
    assert.equal(listCalls(), 2)
  })

  test('T-CHK-012 a covered district with an account, a pickup address and branches costs the courier rate', async ({
    assert,
  }) => {
    const shop = await world()
    const fee = await deliveryFee(shop.shopId, to(DESTINATION))

    // The rate is the courier's, the estimate the zone's.
    assert.deepEqual(fee, courierFee)
    // One call, on the shop's account with its decrypted token, door to door between the branches
    // of the pickup district and of the address's district.
    assert.deepEqual(quotes(), [
      {
        method: 'quoteRate',
        accountId: shop.accountId,
        token: NCM_TOKEN,
        args: {
          originBranchName: shop.origin[0],
          destinationBranchName: shop.destination[0],
          serviceCode: 'Door2Door',
        },
      },
    ])
  })

  test('T-CHK-012 a courier rate below the zone rate is the fee as it is, never mixed with the zone rate', async ({
    assert,
  }) => {
    const shop = await world()
    courier.script.rates = [{ ok: true, value: { chargeMinor: 100 } }]
    const fee = await deliveryFee(shop.shopId, to(DESTINATION))
    assert.deepEqual(fee, { ...courierFee, feeMinor: 100 })
  })

  test('T-CHK-012 {name} falls back to the zone rate without a warning')
    .with([
      { name: 'a shop with no logistics settings', options: { settings: 'none' }, reason: null },
      {
        name: 'a shop in platform mode with an active platform account',
        options: { settings: 'platform' },
        reason: null,
      },
      {
        name: 'a shop whose logistics settings are disabled',
        options: { enabled: false },
        reason: null,
      },
      {
        name: 'an account that is not active',
        options: { accountStatus: 'suspended' },
        reason: 'account_not_active',
      },
      {
        name: 'a provider that is retired, though its adapter is there',
        options: { accountProvider: 'test_retired' },
        reason: 'provider_retired',
      },
      {
        name: 'a sandbox account while the app runs in production',
        options: {},
        production: true,
        reason: 'sandbox_account',
      },
      {
        name: 'a provider that declares no rates',
        options: {},
        noRates: true,
        reason: 'no_rate_capability',
      },
      {
        name: 'a provider with no adapter',
        options: { accountProvider: 'test_courier' },
        reason: 'no_rate_capability',
      },
      {
        name: 'a shop with no pickup address',
        options: { pickup: 'none' },
        reason: 'no_pickup_address',
      },
      {
        name: 'a pickup address that is not the default one',
        options: { pickup: 'not_default' },
        reason: 'no_pickup_address',
      },
      {
        name: 'a default address that is a return address',
        options: { pickup: 'return_only' },
        reason: 'no_pickup_address',
      },
      {
        name: 'a pickup district with no branch',
        options: { originBranches: [] },
        reason: 'no_origin_branch',
      },
      {
        name: 'a destination district with no branch',
        options: { destinationBranches: [] },
        reason: 'no_destination_branch',
      },
      {
        name: 'a destination district whose only branch is inactive',
        options: { destinationBranches: [], inactiveDestination: true },
        reason: 'no_destination_branch',
      },
    ] as {
      name: string
      options: Options
      noRates?: boolean
      production?: boolean
      reason: string | null
    }[])
    .run(async ({ assert }, row) => {
      const shop = await world(row.options)
      if (row.noRates) courier.script.capabilities.rates = false
      // A retired provider that has an adapter: only its flag may stop the quote.
      const restore =
        row.options.accountProvider === 'test_retired'
          ? swapCourierProvider('test_retired', courier.provider)
          : null

      try {
        const out: { fee: DeliveryFee | null } = { fee: null }
        const lines = await captureLogs(async () => {
          out.fee = row.production
            ? await inProductionMode(() => deliveryFee(shop.shopId, to(DESTINATION)))
            : await deliveryFee(shop.shopId, to(DESTINATION))
        })

        assert.deepEqual(out.fee, zoneFee)
        assert.lengthOf(quotes(), 0)
        assert.deepEqual(
          lines.filter((line) => line.level === 'warn' || line.level === 'error'),
          []
        )
        // What follows from the address or the setup is told at `debug` with its reason; a shop
        // that does not book on its own account is not told at all.
        const skipped = lines.filter((line) => line.fields.event === 'logistics.rate_quote_skipped')
        assert.deepEqual(
          skipped.map((line) => [line.level, line.fields.shop_id, line.fields.reason]),
          row.reason === null ? [] : [['debug', shop.shopId, row.reason]]
        )
      } finally {
        restore?.()
      }
    })

  test('T-CHK-012 {name} falls back to the zone rate and warns with the code and the shop only')
    .with([
      { name: 'a timeout', answer: failure('timeout'), code: 'timeout' },
      {
        name: 'a refused connection',
        answer: failure('connection_failed'),
        code: 'connection_failed',
      },
      {
        name: 'a courier that rejects the token',
        answer: failure('auth_failed'),
        code: 'auth_failed',
      },
      {
        name: 'an unreadable answer',
        answer: failure('unexpected_response'),
        code: 'unexpected_response',
      },
      {
        name: 'a zero charge',
        answer: { ok: true, value: { chargeMinor: 0 } },
        code: 'unexpected_response',
      },
      {
        name: 'a negative charge',
        answer: { ok: true, value: { chargeMinor: -100 } },
        code: 'unexpected_response',
      },
      {
        name: 'a charge that is not a whole number of paisa',
        answer: { ok: true, value: { chargeMinor: 150.5 } },
        code: 'unexpected_response',
      },
      { name: 'an adapter that throws', answer: new Error('boom'), code: 'courier_error' },
    ] as {
      name: string
      answer: CourierResult<{ chargeMinor: number }> | Error
      code: string
    }[])
    .run(async ({ assert }, row) => {
      const shop = await world()
      courier.script.rate = row.answer

      const out: { fee: DeliveryFee | null } = { fee: null }
      const lines = await captureLogs(async () => {
        out.fee = await deliveryFee(shop.shopId, to(DESTINATION))
      })

      assert.deepEqual(out.fee, zoneFee)
      assert.lengthOf(quotes(), 1)
      const warned = lines.filter((line) => line.level === 'warn')
      assert.lengthOf(warned, 1)
      assert.deepEqual(warned[0].fields, {
        event: 'logistics.rate_quote_failed',
        shop_id: shop.shopId,
        code: row.code,
      })
      // No branch name, token or address reaches a log line.
      const everything = JSON.stringify(lines)
      for (const secret of [...shop.origin, ...shop.destination, NCM_TOKEN, 'Thamel']) {
        assert.notInclude(everything, secret)
      }
    })

  test('T-CHK-012 the lines go through the logger the caller gives, so they carry the request ID, with the same fields', async ({
    assert,
  }) => {
    const request = logger.child({ request_id: 'req-t-chk-012' })

    // A failed quote warns; a shop whose pickup address is missing is skipped at `debug`.
    const failing = await world()
    courier.script.rate = failure('timeout')
    const skipped = await world({ pickup: 'none' })
    const lines = await captureLogs(async () => {
      await deliveryFee(failing.shopId, to(DESTINATION), { logger: request })
      await deliveryFee(skipped.shopId, to(DESTINATION), { logger: request })
    })

    const told = lines.filter((line) =>
      String(line.fields.event).startsWith('logistics.rate_quote')
    )
    assert.deepEqual(
      told.map((line) => [line.level, line.fields, line.request_id]),
      [
        [
          'warn',
          { event: 'logistics.rate_quote_failed', shop_id: failing.shopId, code: 'timeout' },
          'req-t-chk-012',
        ],
        [
          'debug',
          {
            event: 'logistics.rate_quote_skipped',
            shop_id: skipped.shopId,
            reason: 'no_pickup_address',
          },
          'req-t-chk-012',
        ],
      ]
    )
  })

  test('T-CHK-012 a production account is quoted while the app runs in production', async ({
    assert,
  }) => {
    const shop = await world({ accountEnvironment: 'production' })
    const fee = await inProductionMode(() => deliveryFee(shop.shopId, to(DESTINATION)))
    assert.deepEqual(fee, courierFee)
    assert.lengthOf(quotes(), 1)
  })

  test('T-CHK-012 a call inside a transaction is a bug and never becomes the zone rate, with a warm cache, no account or no coverage', async ({
    assert,
  }) => {
    const warm = await world()
    assert.deepEqual(await deliveryFee(warm.shopId, to(DESTINATION)), courierFee)
    assert.lengthOf(quotes(), 1)
    const inTransaction = (shopId: string) =>
      withTx(async () => deliveryFee(shopId, to(DESTINATION)))

    // The cache holds the rate, and the guard still comes first.
    await assert.rejects(() => inTransaction(warm.shopId), ProviderCallInsideTransaction)
    const bare = await world({ settings: 'none' })
    await assert.rejects(() => inTransaction(bare.shopId), ProviderCallInsideTransaction)
    const uncovered = await world({ covered: false })
    await assert.rejects(() => inTransaction(uncovered.shopId), ProviderCallInsideTransaction)
    assert.lengthOf(quotes(), 1)
  })

  test('T-CHK-012 a district the shop does not cover is not_covered, whatever the courier would say', async ({
    assert,
  }) => {
    const uncovered = await world({ covered: false })
    assert.deepEqual(await deliveryFee(uncovered.shopId, to(DESTINATION)), {
      available: false,
      reason: 'not_covered',
    })

    // Another covered district of the same shop does not cover this one, and one shop's
    // coverage is not another's.
    const covered = await world()
    assert.deepEqual(await deliveryFee(covered.shopId, to(DECOY_DISTRICT)), {
      available: false,
      reason: 'not_covered',
    })
    assert.deepEqual(await deliveryFee(uncovered.shopId, to(DESTINATION)), {
      available: false,
      reason: 'not_covered',
    })
    assert.lengthOf(quotes(), 0)
  })

  test('T-CHK-012 a covered district whose zone has no rate is no_zone_rate, never a free delivery', async ({
    assert,
  }) => {
    // The shop has a rate for the other zone only.
    const shop = await world({ rated: false })
    assert.deepEqual(await deliveryFee(shop.shopId, to(DESTINATION)), {
      available: false,
      reason: 'no_zone_rate',
    })
    assert.lengthOf(quotes(), 0)
  })

  test('T-CHK-012 of several branches in a district, the first by name is used', async ({
    assert,
  }) => {
    const shop = await world({
      originBranches: ['ZED ORIGIN', 'MID ORIGIN', 'ALPHA ORIGIN'],
      destinationBranches: ['ZED DESTINATION', 'ALPHA DESTINATION', 'MID DESTINATION'],
      inactiveDestination: true,
    })
    const fee = await deliveryFee(shop.shopId, to(DESTINATION))

    assert.deepEqual(fee, courierFee)
    // The inactive branch, the branch of another district and the one of another courier all
    // sort before these, and none is a candidate.
    const asked = quotes().map((call) => call.args as CourierRateRequest)
    assert.deepEqual(asked, [
      {
        originBranchName: shop.origin[2],
        destinationBranchName: shop.destination[1],
        serviceCode: 'Door2Door',
      },
    ])
  })
})

test.group('T-CHK-012 delivery fee: the cache of courier rates', (group) => {
  let courier: FakeCourier
  group.each.setup(() => {
    courier = fakeCourier()
    // No assigned branch by default: the pickup district chooses (TINKUNE may exist from another suite).
    courier.script.assigned = []
    resetDeliveryFeeCache()
    return () => {
      courier.restore()
      resetDeliveryFeeCache()
    }
  })

  const quotes = () => courier.calls.filter((call) => call.method === 'quoteRate')

  test('T-CHK-012 a successful rate is kept for ten minutes [A-66]', ({ assert }) => {
    assert.equal(COURIER_RATE_TTL_MS, 10 * 60_000)
  })

  test('T-CHK-012 a failed quote is remembered for 60 seconds', ({ assert }) => {
    assert.equal(COURIER_RATE_FAILURE_TTL_MS, 60_000)
  })

  test('T-CHK-012 a second quote within 10 minutes makes no provider call and sees the same fee', async ({
    assert,
  }) => {
    const shop = await world()
    const first = await deliveryFee(shop.shopId, to(DESTINATION))
    assert.deepEqual(first, courierFee)
    assert.lengthOf(quotes(), 1)

    // The courier would now answer differently, or not at all: the quote is not asked again.
    courier.script.rate = { ok: true, value: { chargeMinor: 99999 } }
    const second = await deliveryFee(shop.shopId, to(DESTINATION))
    courier.script.rate = failure('timeout')
    const third = await afterMs(9 * 60_000, () => deliveryFee(shop.shopId, to(DESTINATION)))

    assert.deepEqual(second, first)
    assert.deepEqual(third, first)
    assert.lengthOf(quotes(), 1)
  })

  test('T-CHK-012 after the reset the courier is asked again', async ({ assert }) => {
    const shop = await world()
    await deliveryFee(shop.shopId, to(DESTINATION))
    resetDeliveryFeeCache()
    courier.script.rate = { ok: true, value: { chargeMinor: 20000 } }
    const fee = await deliveryFee(shop.shopId, to(DESTINATION))

    assert.deepEqual(fee, { ...courierFee, feeMinor: 20000 })
    assert.lengthOf(quotes(), 2)
  })

  test('T-CHK-012 after 10 minutes the courier is asked again', async ({ assert }) => {
    const shop = await world()
    await deliveryFee(shop.shopId, to(DESTINATION))
    courier.script.rate = { ok: true, value: { chargeMinor: 20000 } }
    const fee = await afterMs(10 * 60_000 + 1000, () => deliveryFee(shop.shopId, to(DESTINATION)))

    assert.deepEqual(fee, { ...courierFee, feeMinor: 20000 })
    assert.lengthOf(quotes(), 2)
  })

  test('T-CHK-012 a failed quote is remembered: within 60 seconds the zone rate answers with no call and no second warning', async ({
    assert,
  }) => {
    const first = await world()
    const second = await world({ branchesOf: first })
    courier.script.rates = [failure('timeout')]

    const out: { fees: DeliveryFee[] } = { fees: [] }
    const lines = await captureLogs(async () => {
      out.fees.push(await deliveryFee(first.shopId, to(DESTINATION)))
      out.fees.push(await deliveryFee(first.shopId, to(DESTINATION)))
      out.fees.push(await afterMs(30_000, () => deliveryFee(first.shopId, to(DESTINATION))))
    })

    assert.deepEqual(out.fees, [zoneFee, zoneFee, zoneFee])
    assert.lengthOf(quotes(), 1)
    assert.lengthOf(
      lines.filter((line) => line.level === 'warn'),
      1
    )
    // The memory is of one route: another account on the same branches is quoted at once.
    assert.deepEqual(await deliveryFee(second.shopId, to(DESTINATION)), courierFee)
    assert.lengthOf(quotes(), 2)
  })

  test('T-CHK-012 after 60 seconds a failed route is quoted again, and a success is then kept', async ({
    assert,
  }) => {
    const shop = await world()
    courier.script.rates = [failure('timeout')]
    assert.deepEqual(await deliveryFee(shop.shopId, to(DESTINATION)), zoneFee)
    assert.lengthOf(quotes(), 1)

    const recovered = await afterMs(61_000, () => deliveryFee(shop.shopId, to(DESTINATION)))
    assert.deepEqual(recovered, courierFee)
    assert.lengthOf(quotes(), 2)

    const kept = await deliveryFee(shop.shopId, to(DESTINATION))
    assert.deepEqual(kept, courierFee)
    assert.lengthOf(quotes(), 2)
  })

  test('T-CHK-012 callers that meet a cold route at the same moment share one provider call', async ({
    assert,
  }) => {
    const shop = await world()
    const held = holdQuotes(courier)
    const first = deliveryFee(shop.shopId, to(DESTINATION))
    // The first caller is inside the provider call before the second starts.
    await held.arrived
    const second = deliveryFee(shop.shopId, to(DESTINATION))
    try {
      await secondCallerSettles(quotes)
      assert.lengthOf(quotes(), 1)
    } finally {
      held.release()
    }

    const [one, two] = await Promise.all([first, second])
    assert.deepEqual(one, courierFee)
    assert.deepEqual(two, courierFee)
    assert.lengthOf(quotes(), 1)
  })

  test('T-CHK-012 a shared call that fails gives both callers the zone rate, one quote and one warning, and is remembered', async ({
    assert,
  }) => {
    const shop = await world()
    courier.script.rate = failure('timeout')
    const held = holdQuotes(courier)
    const out: { fees: DeliveryFee[] } = { fees: [] }
    const lines = await captureLogs(async () => {
      const first = deliveryFee(shop.shopId, to(DESTINATION))
      await held.arrived
      const second = deliveryFee(shop.shopId, to(DESTINATION))
      try {
        await secondCallerSettles(quotes)
      } finally {
        held.release()
      }
      out.fees = await Promise.all([first, second])
    })
    assert.deepEqual(out.fees, [zoneFee, zoneFee])
    assert.lengthOf(quotes(), 1)
    assert.lengthOf(
      lines.filter((line) => line.level === 'warn'),
      1
    )
    // Within the failure window the route is not asked again.
    const later = await afterMs(30_000, () => deliveryFee(shop.shopId, to(DESTINATION)))
    assert.deepEqual(later, zoneFee)
    assert.lengthOf(quotes(), 1)
  })

  test('T-CHK-012 the destination is part of the key: two districts of one shop are quoted and kept apart', async ({
    assert,
  }) => {
    const shop = await world()
    // A second covered district, in the valley, with its own branch (the decoy) and rate.
    await db
      .table('shop_delivery_coverage')
      .insert({ shop_id: shop.shopId, district_code: DECOY_DISTRICT })
    await db.table('shop_shipping_rates').insert({
      shop_id: shop.shopId,
      zone_code: OTHER_ZONE,
      fee_minor: 7000,
      est_min_days: 1,
      est_max_days: 2,
    })
    courier.script.rates = [
      { ok: true, value: { chargeMinor: 12000 } },
      { ok: true, value: { chargeMinor: 13000 } },
    ]

    const kaski = await deliveryFee(shop.shopId, to(DESTINATION))
    const valley = await deliveryFee(shop.shopId, to(DECOY_DISTRICT))
    const kaskiAgain = await deliveryFee(shop.shopId, to(DESTINATION))
    const valleyAgain = await deliveryFee(shop.shopId, to(DECOY_DISTRICT))

    assert.deepEqual(kaski, { ...courierFee, feeMinor: 12000 })
    assert.deepEqual(valley, {
      available: true,
      feeMinor: 13000,
      source: 'courier_rate',
      zoneCode: OTHER_ZONE,
      estMinDays: 1,
      estMaxDays: 2,
    })
    assert.deepEqual(kaskiAgain, kaski)
    assert.deepEqual(valleyAgain, valley)
    assert.deepEqual(
      quotes().map((call) => (call.args as CourierRateRequest).destinationBranchName),
      [shop.destination[0], shop.decoy]
    )
  })

  test('T-CHK-012 courierRateKey trims the branch names as the adapter does and keeps every part apart', ({
    assert,
  }) => {
    const request: CourierRateRequest = {
      originBranchName: 'TINKUNE',
      destinationBranchName: 'POKHARA',
      serviceCode: 'Door2Door',
    }
    const key = courierRateKey('account-1', request)
    assert.equal(
      courierRateKey('account-1', {
        ...request,
        originBranchName: ' TINKUNE\t',
        destinationBranchName: '\nPOKHARA ',
      }),
      key
    )
    assert.notEqual(courierRateKey('account-2', request), key)
    assert.notEqual(courierRateKey('account-1', { ...request, originBranchName: 'POKHARA' }), key)
    assert.notEqual(
      courierRateKey('account-1', { ...request, destinationBranchName: 'KASKI' }),
      key
    )
    assert.notEqual(courierRateKey('account-1', { ...request, serviceCode: 'Branch2Door' }), key)
    // Two names that join to the same text are still two keys.
    assert.notEqual(
      courierRateKey('account-1', {
        ...request,
        originBranchName: 'A B',
        destinationBranchName: 'C',
      }),
      courierRateKey('account-1', {
        ...request,
        originBranchName: 'A',
        destinationBranchName: 'B C',
      })
    )
  })

  test('T-CHK-012 the cache is keyed by account: another shop on the same branches is quoted itself', async ({
    assert,
  }) => {
    const first = await world()
    const second = await world({ branchesOf: first })
    courier.script.rates = [
      { ok: true, value: { chargeMinor: 12000 } },
      { ok: true, value: { chargeMinor: 13000 } },
    ]

    const one = await deliveryFee(first.shopId, to(DESTINATION))
    const two = await deliveryFee(second.shopId, to(DESTINATION))
    const oneAgain = await deliveryFee(first.shopId, to(DESTINATION))
    const twoAgain = await deliveryFee(second.shopId, to(DESTINATION))

    assert.deepEqual(one, { ...courierFee, feeMinor: 12000 })
    assert.deepEqual(two, { ...courierFee, feeMinor: 13000 })
    assert.deepEqual(oneAgain, one)
    assert.deepEqual(twoAgain, two)
    assert.deepEqual(
      quotes().map((call) => call.accountId),
      [first.accountId, second.accountId]
    )
  })

  test('T-CHK-012 a fallback caused by a gap in the setup is not remembered: once the gap is closed the courier is asked', async ({
    assert,
  }) => {
    const shop = await world({ pickup: 'none' })
    assert.deepEqual(await deliveryFee(shop.shopId, to(DESTINATION)), zoneFee)
    assert.deepEqual(await deliveryFee(shop.shopId, to(DESTINATION)), zoneFee)
    assert.lengthOf(quotes(), 0)

    await insertPickup(shop.shopId, { is_default: true })
    const fee = await deliveryFee(shop.shopId, to(DESTINATION))
    assert.deepEqual(fee, courierFee)
    assert.lengthOf(quotes(), 1)
  })

  test('T-CHK-012 RateCache keeps a rate until its time is up and holds a bounded number', ({
    assert,
  }) => {
    const cache = new RateCache(1000, 2)
    cache.set('a', 100, 0)
    assert.equal(cache.get('a', 0), 100)
    assert.equal(cache.get('a', 999), 100)
    assert.isNull(cache.get('a', 1000))
    assert.isNull(cache.get('missing', 0))

    // Over the limit, the oldest goes.
    cache.set('a', 1, 0)
    cache.set('b', 2, 0)
    cache.set('c', 3, 0)
    assert.isNull(cache.get('a', 1))
    assert.equal(cache.get('b', 1), 2)
    assert.equal(cache.get('c', 1), 3)

    // An expired entry goes before a live one, though the live one is older in the map.
    const other = new RateCache(1000, 2)
    other.set('new', 2, 900)
    other.set('old', 1, 0)
    other.set('third', 3, 1000)
    assert.isNull(other.get('old', 1000))
    assert.equal(other.get('new', 1000), 2)
    assert.equal(other.get('third', 1000), 3)

    // A key set again takes the new value and a new time.
    other.set('new', 5, 1000)
    assert.equal(other.get('new', 1999), 5)
    assert.isNull(other.get('new', 2000))

    other.clear()
    assert.isNull(other.get('third', 1000))
  })
})
