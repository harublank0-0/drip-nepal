import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import type { CourierBranch } from '#modules/logistics/providers/courier_provider'
import { syncBranches } from '#modules/logistics/jobs/sync_branches'
import { verifyAccount } from '#modules/logistics/jobs/verify_account'
import {
  rekeyShopCourierAccount,
  setLogisticsAccountStatus,
} from '#modules/logistics/actions/courier_accounts'
import { bookCourierShipment } from '#modules/orders/actions/book_courier_shipment'
import { accountHasUnfinishedShipments } from '#modules/orders/queries'
import { bookCourierShipmentJob } from '#modules/orders/jobs/book_courier_shipment'
import {
  pollCourierStatuses,
  sweepCourierBookings,
  sweepCourierEvents,
} from '#modules/orders/jobs/courier_schedules'
import { processCourierEventJob } from '#modules/orders/jobs/process_courier_event'
import { resolveCourierEvent } from '#modules/orders/actions/courier_bookings'
import { claimBookingAttempt } from '#modules/logistics/actions/booking_attempts'
import type { Actor } from '#modules/platform/actor'
import {
  activeShop,
  ensureBranches,
  courierWorld,
  fakeCourier,
  insertNcmAccount,
  NCM_TOKEN,
  notOwnShop,
  type CourierWorld,
  type FakeCourier,
} from '#tests/support/courier'
import { FIRST_TRY, LAST_TRY, queued, useJobBoss } from '#tests/support/jobs'
import { captureLogs } from '#tests/support/logs'
import { inProductionMode, onStaging } from '#tests/support/production'
import { insertLocation, insertUser } from '#tests/support/schema_rows'

/*
 * The M6 courier jobs one by one (docs/04a §9.9–§9.14, docs/05 §6.3):
 * T-SHOP-114 (branch sync), T-SHOP-116 (account verification and status, the
 * account side of an `auth_failed`) and T-FUL-113 (the booking and event
 * sweepers and the status poll). The courier is scripted.
 */

const branch = (name: string, values: Partial<CourierBranch> = {}): CourierBranch => ({
  name,
  externalBranchId: null,
  code: null,
  courierDistrict: null,
  coveredAreas: null,
  phone: null,
  latitude: null,
  longitude: null,
  ...values,
})

const branchRows = () => db.from('logistics_branches').where('provider_code', 'ncm').orderBy('name')

const owner = (shopId: string, userId: string): Actor => ({
  type: 'shop_member',
  userId,
  role: `shop:${shopId}:owner`,
  requestId: null,
})

const admin = async (): Promise<Actor> => ({
  type: 'platform_staff',
  userId: await insertUser(),
  role: 'platform:platform_admin',
  requestId: null,
})

// A member of a value read asynchronously (lint: no member access on an await expression).
async function pick<T, K extends keyof T>(value: Promise<T>, member: K) {
  const resolved = await value
  return resolved[member]
}

async function accountRow(id: string) {
  return db.from('logistics_accounts').where('id', id).first()
}

test.group('T-SHOP-114 logistics_branches sync', (group) => {
  let courier: FakeCourier
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    courier = fakeCourier()
    return () => courier.restore()
  })

  test('T-SHOP-114 syncing the same list twice changes nothing', async ({ assert }) => {
    const { shopId } = await activeShop()
    await insertNcmAccount(shopId)
    courier.script.branches = [
      branch('TINKUNE', {
        externalBranchId: '101',
        code: 'TINK1',
        latitude: 27.6866,
        longitude: 85.3479,
      }),
      branch('POKHARA', { externalBranchId: '102', code: 'PKR1' }),
    ]
    const first = await syncBranches({ provider_code: 'ncm' })
    assert.deepEqual(first, {
      kind: 'synced',
      inserted: 2,
      updated: 0,
      deactivated: 0,
      reactivated: 0,
    })
    // T-CHK-021: each branch keeps where it is, which prices a delivery by the customer's pin.
    const stored = await branchRows()
    assert.deepEqual(
      stored.map((row) => [row.name, row.latitude_microdeg, row.longitude_microdeg]),
      [
        ['POKHARA', null, null],
        ['TINKUNE', 27_686_600, 85_347_900],
      ]
    )
    const before = await branchRows()
    const second = await syncBranches({ provider_code: 'ncm' })
    assert.deepEqual(second, {
      kind: 'synced',
      inserted: 0,
      updated: 0,
      deactivated: 0,
      reactivated: 0,
    })
    const after = await branchRows()
    assert.deepEqual(
      after.map((row) => [row.id, row.name, row.external_branch_id, row.is_active]),
      before.map((row) => [row.id, row.name, row.external_branch_id, row.is_active])
    )
  })

  test('T-SHOP-114 a missing branch becomes inactive and is reactivated when it returns', async ({
    assert,
  }) => {
    const { shopId } = await activeShop()
    await insertNcmAccount(shopId)
    const all = ['A', 'B', 'C'].map((name, i) =>
      branch(`BRANCH ${name}`, { externalBranchId: `${200 + i}` })
    )
    courier.script.branches = all
    await syncBranches({ provider_code: 'ncm' })
    courier.script.branches = all.slice(0, 2)
    const without = await syncBranches({ provider_code: 'ncm' })
    assert.equal(without.kind === 'synced' && without.deactivated, 1)
    const inactive = await db.from('logistics_branches').where('name', 'BRANCH C').first()
    assert.isFalse(inactive.is_active)
    courier.script.branches = all
    const back = await syncBranches({ provider_code: 'ncm' })
    assert.equal(back.kind === 'synced' && back.reactivated, 1)
    const active = await db.from('logistics_branches').where('name', 'BRANCH C').first()
    assert.equal(active.id, inactive.id, 'the same row returns')
    assert.isTrue(active.is_active)
  })

  test('T-SHOP-114 a failed call, an empty list, a mass deactivation or a name clash changes nothing', async ({
    assert,
  }) => {
    const { shopId } = await activeShop()
    await insertNcmAccount(shopId)
    const all = ['A', 'B', 'C', 'D'].map((name, i) =>
      branch(`BRANCH ${name}`, { externalBranchId: `${300 + i}` })
    )
    courier.script.branches = all
    await syncBranches({ provider_code: 'ncm' })
    const before = await branchRows()
    courier.script.branchesResult = {
      ok: false,
      error: { code: 'timeout', httpStatus: null, fields: [], retryable: false },
    }
    assert.deepEqual(await syncBranches({ provider_code: 'ncm' }), {
      kind: 'refused',
      reason: 'call_failed',
    })
    courier.script.branchesResult = null
    courier.script.branches = []
    assert.deepEqual(await syncBranches({ provider_code: 'ncm' }), {
      kind: 'refused',
      reason: 'empty_list',
    })
    courier.script.branches = all.slice(0, 1)
    assert.deepEqual(await syncBranches({ provider_code: 'ncm' }), {
      kind: 'refused',
      reason: 'mass_deactivation',
    })
    courier.script.branches = [...all.slice(0, 3), branch('BRANCH D', { externalBranchId: '999' })]
    assert.deepEqual(await syncBranches({ provider_code: 'ncm' }), {
      kind: 'refused',
      reason: 'name_clash',
    })
    const after = await branchRows()
    assert.deepEqual(
      after.map((row) => [row.name, row.external_branch_id, row.is_active]),
      before.map((row) => [row.name, row.external_branch_id, row.is_active])
    )
  })

  test('T-SHOP-114 with no active account the sync stops; district_code is filled only while null', async ({
    assert,
  }) => {
    courier.script.branches = [branch('TINKUNE', { courierDistrict: 'Kathmandu' })]
    assert.deepEqual(await syncBranches({ provider_code: 'ncm' }), {
      kind: 'refused',
      reason: 'no_active_account',
    })
    const { shopId } = await activeShop()
    await insertNcmAccount(shopId)
    await insertLocation()
    await syncBranches({ provider_code: 'ncm' })
    const filled = await db.from('logistics_branches').where('name', 'TINKUNE').first()
    assert.equal(filled.district_code, '306')
    // Staff set another district by hand: the sync leaves a set value.
    await db
      .table('districts')
      .insert({ code: '399', province_code: '3', name_en: 'Elsewhere', name_ne: 'अन्यत्र' })
    await db.from('logistics_branches').where('id', filled.id).update({ district_code: '399' })
    await syncBranches({ provider_code: 'ncm' })
    const kept = await db.from('logistics_branches').where('id', filled.id).first()
    assert.equal(kept.district_code, '399')
  })

  test('T-SHOP-114 in production the list is read with a production account only, on staging with a sandbox one', async ({
    assert,
  }) => {
    const { shopId } = await activeShop()
    await insertNcmAccount(shopId)
    courier.script.branches = [branch('TINKUNE')]
    const sync = () => syncBranches({ provider_code: 'ncm' })
    assert.deepEqual(await inProductionMode(sync), { kind: 'refused', reason: 'no_active_account' })
    const staging = await onStaging(sync)
    assert.equal(staging.kind, 'synced')
    await insertNcmAccount(shopId, { environment: 'production' })
    const production = await inProductionMode(sync)
    assert.equal(production.kind, 'synced')
  })

  test('T-SHOP-114 a code moves with the courier’s list, also from a branch that closed, and a repeated code or ID stops nothing', async ({
    assert,
  }) => {
    const { shopId } = await activeShop()
    await insertNcmAccount(shopId)
    const sync = () => syncBranches({ provider_code: 'ncm' })
    const codes = async () => {
      const rows = await branchRows()
      return rows.map((row) => [row.name, row.external_branch_id, row.code, row.is_active])
    }
    const a = branch('BRANCH A', { externalBranchId: '1', code: 'AAA' })
    const b = branch('BRANCH B', { externalBranchId: '2', code: 'BBB' })
    const c = branch('BRANCH C', { externalBranchId: '3', code: 'CCC' })
    courier.script.branches = [a, b, c]
    await sync()
    // A and B swap their codes, C closes, and a new branch takes the code C had.
    courier.script.branches = [
      { ...a, code: 'BBB' },
      { ...b, code: 'AAA' },
      branch('BRANCH D', { externalBranchId: '4', code: 'CCC' }),
    ]
    const moved = await sync()
    assert.equal(moved.kind, 'synced')
    assert.deepEqual(await codes(), [
      ['BRANCH A', '1', 'BBB', true],
      ['BRANCH B', '2', 'AAA', true],
      ['BRANCH C', '3', null, false],
      ['BRANCH D', '4', 'CCC', true],
    ])
    // A list that gives one code, or one ID, twice: the first keeps it.
    courier.script.branches = [
      { ...a, code: 'BBB' },
      { ...b, code: 'BBB' },
      branch('BRANCH D', { externalBranchId: '4', code: 'CCC' }),
      branch('BRANCH E', { externalBranchId: '4' }),
    ]
    const repeated = await sync()
    assert.equal(repeated.kind, 'synced')
    assert.deepEqual(await codes(), [
      ['BRANCH A', '1', 'BBB', true],
      ['BRANCH B', '2', null, true],
      ['BRANCH C', '3', null, false],
      ['BRANCH D', '4', 'CCC', true],
    ])
  })

  test("T-SHOP-114 a shipment cannot name another courier's branch", async ({ assert }) => {
    const world: CourierWorld = await courierWorld()
    await db
      .table('logistics_providers')
      .insert({ code: 'test_courier', name: 'Test Courier', is_active: true })
      .onConflict('code')
      .ignore()
    const [foreign] = await db
      .table('logistics_branches')
      .insert({ provider_code: 'test_courier', name: 'FOREIGN BRANCH' })
      .returning('id')
    const error = await bookCourierShipment(
      {
        shopId: world.shopId,
        shopOrderNumber: world.shopOrder.number,
        accountId: world.accountId,
        pickupAddressId: world.addressId,
        serviceCode: 'Door2Door',
        originBranchId: foreign.id,
        destinationBranchId: world.destinationBranchId,
      },
      { actor: owner(world.shopId, world.ownerId), idempotency: null, present: (s) => s }
    ).then(
      () => null,
      (e) => e
    )
    assert.equal(error?.problemCode, 'VALIDATION_FAILED')
    assert.equal(error?.options.errors?.[0]?.code, 'branch_not_usable')
    const shipment = await db.from('shipments').where('id', world.shipmentId).first()
    assert.equal(shipment.status, 'pending')
  })
})

test.group('T-SHOP-116 courier account verification and status', (group) => {
  let courier: FakeCourier
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    courier = fakeCourier()
    return () => courier.restore()
  })

  test('T-SHOP-116 the test call activates a pending account; refused credentials make it invalid', async ({
    assert,
  }) => {
    const { shopId } = await activeShop()
    const good = await insertNcmAccount(shopId, { status: 'pending', verified_at: null })
    assert.equal(await verifyAccount({ account_id: good, version: 1 }), 'active')
    const activated = await accountRow(good)
    assert.isNotNull(activated.verified_at)
    assert.equal(activated.version, 2)
    const listCall = courier.calls.find((c) => c.method === 'listAssignedBranches')
    assert.equal(listCall?.token, NCM_TOKEN)

    const other = await activeShop()
    const bad = await insertNcmAccount(other.shopId, { status: 'pending', verified_at: null })
    courier.script.assignedError = 'auth_failed'
    assert.equal(await verifyAccount({ account_id: bad, version: 1 }), 'invalid')
    assert.equal(await pick(accountRow(bad), 'status'), 'invalid')
  })

  test('T-SHOP-116 the first verified account of a courier with no branches asks for their sync', async ({
    assert,
  }) => {
    const { shopId } = await activeShop()
    const syncs = async () => {
      const jobs = await queued<{ provider_code: string }>('logistics.sync_branches')
      return jobs.filter((job) => job.data.provider_code === 'ncm').length
    }
    await db.from('logistics_branches').where('provider_code', 'ncm').update({ is_active: false })
    const before = await syncs()
    const first = await insertNcmAccount(shopId, { status: 'pending', verified_at: null })
    assert.equal(await verifyAccount({ account_id: first, version: 1 }), 'active')
    assert.equal(await syncs(), before + 1)

    // With branches to price by, verifying another account asks for nothing.
    await ensureBranches()
    const other = await activeShop()
    const second = await insertNcmAccount(other.shopId, { status: 'pending', verified_at: null })
    assert.equal(await verifyAccount({ account_id: second, version: 1 }), 'active')
    assert.equal(await syncs(), before + 1)
  })

  test('T-SHOP-116 a timeout leaves the account pending for a retry; a stale version changes nothing', async ({
    assert,
  }) => {
    const { shopId } = await activeShop()
    const id = await insertNcmAccount(shopId, { status: 'pending', verified_at: null })
    courier.script.assignedError = 'timeout'
    await assert.rejects(() => verifyAccount({ account_id: id, version: 1 }))
    assert.equal(await pick(accountRow(id), 'status'), 'pending')
    courier.script.assignedError = null
    assert.equal(await verifyAccount({ account_id: id, version: 7 }), 'stale')
    assert.equal(await pick(accountRow(id), 'status'), 'pending')
  })

  test('T-SHOP-116 a booking refused for its credentials makes the account invalid', async ({
    assert,
  }) => {
    const world = await courierWorld()
    courier.script.book.push({
      outcome: 'refused',
      error: { code: 'auth_failed', httpStatus: 401, fields: [], retryable: false },
    })
    await bookCourierShipment(
      {
        shopId: world.shopId,
        shopOrderNumber: world.shopOrder.number,
        accountId: world.accountId,
        pickupAddressId: world.addressId,
        serviceCode: 'Door2Door',
        originBranchId: world.originBranchId,
        destinationBranchId: world.destinationBranchId,
      },
      { actor: owner(world.shopId, world.ownerId), idempotency: null, present: (s) => s }
    )
    const outcome = await bookCourierShipmentJob(
      { shipment_id: world.shipmentId, shop_id: world.shopId },
      FIRST_TRY
    )
    assert.equal(outcome, 'booking_failed')
    assert.equal(await pick(accountRow(world.accountId), 'status'), 'invalid')
  })

  test('T-SHOP-116 a re-key sends an invalid account back to pending, but a suspended one stays suspended', async ({
    assert,
  }) => {
    const { shopId, ownerId } = await activeShop()
    const invalid = await insertNcmAccount(shopId, { status: 'invalid' })
    const rekeyed = await rekeyShopCourierAccount(
      {
        shopId,
        accountId: invalid,
        credentials: { token: 'a-new-token-123456' },
        expectedVersion: 1,
      },
      { actor: owner(shopId, ownerId), present: (a) => a }
    )
    assert.equal(rekeyed.status, 'pending')
    const jobs = await queued<{ account_id: string }>('logistics.verify_account')
    assert.isTrue(jobs.some((job) => job.data.account_id === invalid))

    const other = await activeShop()
    const suspended = await insertNcmAccount(other.shopId)
    await setLogisticsAccountStatus(
      { accountId: suspended, status: 'suspended', reason: 'Reported leaked' },
      {
        actor: await admin(),
        ownShop: notOwnShop,
        unfinishedShipments: accountHasUnfinishedShipments,
        present: (a) => a,
      }
    )
    const version = await pick(accountRow(suspended), 'version')
    const kept = await rekeyShopCourierAccount(
      {
        shopId: other.shopId,
        accountId: suspended,
        credentials: { token: 'another-token-12345' },
        expectedVersion: version,
      },
      { actor: owner(other.shopId, other.ownerId), present: (a) => a }
    )
    assert.equal(kept.status, 'suspended')
    const after = await queued<{ account_id: string }>('logistics.verify_account')
    assert.isFalse(
      after.some((job) => job.data.account_id === suspended),
      'no test call for a suspended account'
    )
  })

  test('T-SHOP-116 staff suspend an account, which then cannot book, and send it back to pending for a new test call', async ({
    assert,
  }) => {
    const world = await courierWorld()
    const actor = await admin()
    const context = {
      actor,
      ownShop: notOwnShop,
      unfinishedShipments: accountHasUnfinishedShipments,
      present: (a: unknown) => a,
    }
    await setLogisticsAccountStatus(
      { accountId: world.accountId, status: 'suspended', reason: 'Investigating' },
      context
    )
    assert.equal(await pick(accountRow(world.accountId), 'status'), 'suspended')
    // 04a §9.9: a suspended account keeps its rows and the shop's default; the booking refuses it.
    const settings = await db.from('shop_logistics_settings').where('shop_id', world.shopId).first()
    assert.deepEqual(
      [settings.fulfillment_mode, settings.default_account_id],
      ['vendor', world.accountId]
    )
    const refusal = await bookCourierShipment(
      {
        shopId: world.shopId,
        shopOrderNumber: world.shopOrder.number,
        accountId: world.accountId,
        pickupAddressId: world.addressId,
        serviceCode: 'Door2Door',
        originBranchId: world.originBranchId,
        destinationBranchId: world.destinationBranchId,
      },
      { actor: owner(world.shopId, world.ownerId), idempotency: null, present: (s) => s }
    ).then(
      () => null,
      (e) => e
    )
    assert.equal(refusal?.options.errors?.[0]?.code, 'account_not_usable')
    await setLogisticsAccountStatus(
      { accountId: world.accountId, status: 'pending', reason: 'Cleared' },
      context
    )
    const row = await accountRow(world.accountId)
    assert.equal(row.status, 'pending')
    const jobs = await queued<{ account_id: string; version: number }>('logistics.verify_account')
    assert.isTrue(
      jobs.some(
        (job) => job.data.account_id === world.accountId && job.data.version === row.version
      )
    )
    const audit = await db.from('audit_logs').where({ subject_id: world.accountId }).orderBy('id')
    assert.deepEqual(
      audit.map((entry) => entry.action),
      ['logistics_account.status_change', 'logistics_account.status_change']
    )
  })
})

test.group('T-FUL-113 the courier sweepers and the status poll', (group) => {
  let courier: FakeCourier
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    courier = fakeCourier()
    return () => courier.restore()
  })

  async function requested() {
    const world = await courierWorld()
    await bookCourierShipment(
      {
        shopId: world.shopId,
        shopOrderNumber: world.shopOrder.number,
        accountId: world.accountId,
        pickupAddressId: world.addressId,
        serviceCode: 'Door2Door',
        originBranchId: world.originBranchId,
        destinationBranchId: world.destinationBranchId,
      },
      { actor: owner(world.shopId, world.ownerId), idempotency: null, present: (s) => s }
    )
    return world
  }

  // In the test's transaction now() stands still: an age of -1 s makes every row old enough.
  const OLD = -1

  test('T-FUL-113 a claim whose worker vanished becomes unknown and the shipment needs reconciliation', async ({
    assert,
  }) => {
    const world = await requested()
    await db.transaction((trx) =>
      claimBookingAttempt(trx, {
        shipmentId: world.shipmentId,
        shopId: world.shopId,
        accountId: world.accountId,
        kind: 'book',
        requestId: null,
      })
    )
    const fresh = await sweepCourierBookings(null)
    assert.equal(fresh.unresolved, 0, 'a young claim is left alone')
    const swept = await sweepCourierBookings(null, OLD)
    assert.equal(swept.unresolved, 1)
    const attempt = await db
      .from('shipment_booking_attempts')
      .where('shipment_id', world.shipmentId)
      .first()
    assert.equal(attempt.outcome, 'unknown')
    const shipment = await db.from('shipments').where('id', world.shipmentId).first()
    assert.equal(shipment.status, 'needs_reconciliation')
    assert.lengthOf(
      courier.calls.filter((c) => c.method === 'book'),
      0,
      'the sweeper never calls the courier'
    )
  })

  test('T-FUL-113 a booking whose job was lost, or whose retries died after a retryable refusal, is sent again', async ({
    assert,
  }) => {
    const world = await requested()
    const before = await queued('orders.book_courier_shipment')
    const young = await sweepCourierBookings(null)
    assert.equal(young.resent, 0)
    const swept = await sweepCourierBookings(null, undefined, OLD)
    assert.equal(swept.resent, 1)
    assert.lengthOf(await queued('orders.book_courier_shipment'), before.length + 1)
    // A retryable refusal leaves it waiting with a finished attempt; if the queue's retries die
    // too, the sweeper is its way out, so it sends the job again.
    courier.script.book.push({
      outcome: 'refused',
      error: { code: 'rate_limited', httpStatus: 429, fields: [], retryable: true },
    })
    await assert.rejects(() =>
      bookCourierShipmentJob({ shipment_id: world.shipmentId, shop_id: world.shopId }, FIRST_TRY)
    )
    const waiting = await db.from('shipments').where('id', world.shipmentId).first()
    assert.equal(waiting.status, 'booking_requested')
    const afterRefusal = await sweepCourierBookings(null, undefined, OLD)
    assert.equal(afterRefusal.resent, 1)
  })

  test('T-FUL-113 a booking with a claim in flight is not sent again', async ({ assert }) => {
    const world = await requested()
    await db.transaction((trx) =>
      claimBookingAttempt(trx, {
        shipmentId: world.shipmentId,
        shopId: world.shopId,
        accountId: world.accountId,
        kind: 'book',
        requestId: null,
      })
    )
    const swept = await sweepCourierBookings(null, undefined, OLD)
    assert.equal(swept.resent, 0)
  })

  test('T-FUL-111 a job that finds an earlier attempt succeeded makes no courier call', async ({
    assert,
  }) => {
    // The state a second job meets when it read the shipment just before the first job finished.
    const world = await requested()
    await db.table('shipment_booking_attempts').insert({
      shipment_id: world.shipmentId,
      shop_id: world.shopId,
      logistics_account_id: world.accountId,
      kind: 'book',
      attempt_no: 1,
      outcome: 'succeeded',
      external_shipment_id: '7777',
      finished_at: db.raw('now()'),
    })
    const outcome = await bookCourierShipmentJob(
      { shipment_id: world.shipmentId, shop_id: world.shopId },
      FIRST_TRY
    )
    assert.equal(outcome, 'not_waiting')
    assert.lengthOf(
      courier.calls.filter((c) => c.method === 'book'),
      0
    )
    assert.lengthOf(
      await db.from('shipment_booking_attempts').where('shipment_id', world.shipmentId),
      1
    )
  })

  test('T-FUL-113 a job the sweeper sends closes every open trigger of the shipment', async ({
    assert,
  }) => {
    const world = await requested()
    await bookCourierShipmentJob(
      { shipment_id: world.shipmentId, shop_id: world.shopId },
      FIRST_TRY
    )
    const { external_shipment_id: externalId } = await db
      .from('shipments')
      .where('id', world.shipmentId)
      .first()
    courier.script.statuses.set(externalId, 'Pickup Order Created')
    await pollCourierStatuses(FIRST_TRY)
    courier.script.history.set(externalId, [])
    await processCourierEventJob(
      { shipment_id: world.shipmentId, shop_id: world.shopId, courier_event_id: null },
      FIRST_TRY
    )
    const open = await db
      .from('courier_events')
      .where('shipment_id', world.shipmentId)
      .whereIn('processing_status', ['pending', 'failed'])
    assert.lengthOf(open, 0, 'the poll trigger was answered by the history read')
    assert.equal(await pick(sweepCourierEvents(null, OLD), 'resent'), 0)
  })

  test('T-FUL-113 a shipment with a held reading is not swept and its job reads no history; after the hold it is swept again', async ({
    assert,
  }) => {
    const world = await requested()
    await bookCourierShipmentJob(
      { shipment_id: world.shipmentId, shop_id: world.shopId },
      FIRST_TRY
    )
    const { external_shipment_id: externalId } = await db
      .from('shipments')
      .where('id', world.shipmentId)
      .first()
    const base = {
      logistics_account_id: world.accountId,
      external_shipment_id: externalId,
      shipment_id: world.shipmentId,
      shop_id: world.shopId,
      source: 'history',
      payload: { status: 'x' },
    }
    await db.table('courier_events').insert([
      {
        ...base,
        event_key: `history:${externalId}:held`,
        raw_status: 'Teleported',
        processing_status: 'held',
        processed_at: db.raw('now()'),
        hold_reason: 'unmapped_status',
      },
      { ...base, event_key: `history:${externalId}:later`, raw_status: 'Pickup Complete' },
      {
        ...base,
        source: 'poll',
        event_key: `poll:${externalId}:during-hold`,
        raw_status: 'Delivered',
      },
    ])
    assert.equal(await pick(sweepCourierEvents(null, OLD), 'resent'), 0)
    const historyCalls = () => courier.calls.filter((c) => c.method === 'getStatusHistory').length
    const before = historyCalls()
    const outcome = await processCourierEventJob(
      { shipment_id: world.shipmentId, shop_id: world.shopId, courier_event_id: null },
      FIRST_TRY
    )
    assert.equal(outcome, 'held_earlier')
    assert.equal(historyCalls(), before, 'no courier call while held')
    // The trigger that arrived during the hold stays open, so once staff resolve the hold the
    // sweeper keeps the shipment moving even if the resolution's own job fails.
    const trigger = await db
      .from('courier_events')
      .where({ shipment_id: world.shipmentId, source: 'poll' })
      .first()
    assert.equal(trigger.processing_status, 'pending')
    const held = await db
      .from('courier_events')
      .where({ shipment_id: world.shipmentId, processing_status: 'held' })
      .first()
    await resolveCourierEvent(
      { eventId: held.id, status: 'ignored', note: 'NCM internal label' },
      { actor: await admin(), ownShop: notOwnShop }
    )
    assert.equal(await pick(sweepCourierEvents(null, OLD), 'resent'), 1)
  })

  test('T-FUL-113 an open courier event gets its job sent again once it is old', async ({
    assert,
  }) => {
    const world = await requested()
    await bookCourierShipmentJob(
      { shipment_id: world.shipmentId, shop_id: world.shopId },
      FIRST_TRY
    )
    const shipment = await db.from('shipments').where('id', world.shipmentId).first()
    await db.table('courier_events').insert({
      logistics_account_id: world.accountId,
      source: 'poll',
      event_key: `poll:${shipment.external_shipment_id}:test`,
      external_shipment_id: shipment.external_shipment_id,
      shipment_id: world.shipmentId,
      shop_id: world.shopId,
      raw_status: 'Pickup Complete',
      payload: { status: 'Pickup Complete' },
    })
    assert.equal(await pick(sweepCourierEvents(null), 'resent'), 0)
    assert.equal(await pick(sweepCourierEvents(null, OLD), 'resent'), 1)
    const jobs = await queued<{ shipment_id: string }>('orders.process_courier_event')
    assert.isTrue(jobs.some((job) => job.data.shipment_id === world.shipmentId))
  })

  test('T-FUL-113 the poll sends a job only for a label it has not seen', async ({ assert }) => {
    const world = await requested()
    await bookCourierShipmentJob(
      { shipment_id: world.shipmentId, shop_id: world.shopId },
      FIRST_TRY
    )
    const { external_shipment_id: externalId } = await db
      .from('shipments')
      .where('id', world.shipmentId)
      .first()
    courier.script.statuses.set(externalId, 'Pickup Order Created')
    const first = await pollCourierStatuses(FIRST_TRY)
    assert.equal(first.triggered, 1)
    const again = await pollCourierStatuses(FIRST_TRY)
    assert.equal(again.triggered, 0, 'the same label again')
    courier.script.statuses.set(externalId, 'Pickup Complete')
    const moved = await pollCourierStatuses(FIRST_TRY)
    assert.equal(moved.triggered, 1)
    const polls = await db
      .from('courier_events')
      .where({ shipment_id: world.shipmentId, source: 'poll' })
    assert.lengthOf(polls, 2)
    const jobs = await queued<{ shipment_id: string }>('orders.process_courier_event')
    assert.lengthOf(
      jobs.filter((job) => job.data.shipment_id === world.shipmentId),
      2
    )
  })

  // A booked parcel of a shop of its own, and so of an account of its own.
  async function booked() {
    const world = await requested()
    await bookCourierShipmentJob(
      { shipment_id: world.shipmentId, shop_id: world.shopId },
      FIRST_TRY
    )
    const shipment = await db.from('shipments').where('id', world.shipmentId).first()
    return { ...world, externalId: String(shipment.external_shipment_id) }
  }

  // A parcel the courier has picked up.
  async function onItsWay() {
    const world = await booked()
    courier.script.history.set(world.externalId, [
      {
        externalShipmentId: world.externalId,
        rawEvent: null,
        rawStatus: 'Pickup Complete',
        occurredAt: new Date(),
      },
    ])
    courier.script.statuses.set(world.externalId, 'Pickup Complete')
    await pollCourierStatuses(FIRST_TRY)
    const jobs = await queued<Parameters<typeof processCourierEventJob>[0]>(
      'orders.process_courier_event'
    )
    for (const job of jobs.filter(({ data }) => data.shipment_id === world.shipmentId)) {
      await processCourierEventJob(job.data, FIRST_TRY)
    }
    courier.script.statuses.delete(world.externalId)
    const shipment = await db.from('shipments').where('id', world.shipmentId).firstOrFail()
    if (shipment.status !== 'shipped') throw new Error(`not picked up: ${shipment.status}`)
    return world
  }

  const unanswered = (world: { accountId: string; shipmentId: string }) => ({
    event: 'alert',
    alert: 'courier.poll_unanswered',
    account_id: world.accountId,
    shipment_id: world.shipmentId,
    parcels: 1,
  })

  // The alerts a poll raised, whether it ended or threw to be tried again.
  async function pollAlerts(job: typeof FIRST_TRY) {
    let failure: unknown = null
    const lines = await captureLogs(async () => {
      try {
        await pollCourierStatuses(job)
      } catch (error) {
        failure = error
      }
    })
    const alerts = lines
      .filter((line) => line.fields.event === 'alert')
      .map(({ fields }) => ({ ...fields }))
    return { alerts, failure }
  }

  test('T-FUL-113 a label the history did not hold yet, or one that came back, is read again after a while', async ({
    assert,
  }) => {
    const world = await booked()
    const reading = (rawStatus: string, hour: number) => ({
      externalShipmentId: world.externalId,
      rawEvent: null,
      rawStatus,
      occurredAt: new Date(Date.UTC(2026, 10, 20, hour)),
    })
    const poll = async (rereadSeconds?: number) => {
      const { triggered } = await pollCourierStatuses(FIRST_TRY, rereadSeconds)
      return triggered
    }
    const read = () =>
      processCourierEventJob(
        { shipment_id: world.shipmentId, shop_id: world.shopId, courier_event_id: null },
        FIRST_TRY
      )
    const status = async () => {
      const row = await db.from('shipments').where('id', world.shipmentId).first()
      return row.status as string
    }

    // The courier's list names the pickup before its history does.
    courier.script.statuses.set(world.externalId, 'Pickup Complete')
    courier.script.history.set(world.externalId, [])
    assert.equal(await poll(), 1)
    await read()
    assert.equal(await status(), 'booked')
    assert.equal(await poll(), 0, 'read a moment ago')
    assert.equal(await poll(OLD), 1)
    const pickup = reading('Pickup Complete', 4)
    courier.script.history.set(world.externalId, [pickup])
    await read()
    assert.equal(await status(), 'shipped')
    assert.equal(await poll(OLD), 0, 'the latest reading says the same')

    // The parcel goes back to the branch and out again: the label came back.
    const first = reading('Sent for Delivery', 5)
    const back = reading('Arrived at KATHMANDU', 6)
    courier.script.statuses.set(world.externalId, 'Sent for Delivery')
    courier.script.history.set(world.externalId, [pickup, first, back])
    assert.equal(await poll(OLD), 1)
    await read()
    assert.equal(await status(), 'out_for_delivery')
    assert.equal(await poll(OLD), 1)
    const second = reading('Sent for Delivery', 8)
    courier.script.history.set(world.externalId, [pickup, first, back, second])
    await read()
    assert.equal(await poll(OLD), 0)
  })

  test('T-FUL-113 a key the courier refuses makes the account invalid with one alert, and the other accounts are still read', async ({
    assert,
  }) => {
    const refused = await booked()
    const healthy = await booked()
    courier.script.statuses.set(refused.externalId, 'Pickup Complete')
    courier.script.statuses.set(healthy.externalId, 'Pickup Complete')
    courier.script.statusErrors.set(refused.accountId, {
      code: 'auth_failed',
      httpStatus: 401,
      fields: [],
      retryable: false,
    })
    const first = await pollAlerts(FIRST_TRY)
    assert.isNull(first.failure, 'a second try would be refused too')
    assert.deepEqual(first.alerts, [
      {
        event: 'alert',
        alert: 'courier.poll_failed',
        account_id: refused.accountId,
        code: 'auth_failed',
      },
    ])
    assert.equal(await pick(accountRow(refused.accountId), 'status'), 'invalid')
    assert.equal(await pick(accountRow(healthy.accountId), 'status'), 'active')
    const read = await db.from('courier_events').where({ source: 'poll' }).select('shipment_id')
    assert.deepEqual(
      read.map((row) => row.shipment_id),
      [healthy.shipmentId]
    )

    // The account says `invalid` now, so the next poll says nothing more.
    const second = await pollAlerts(LAST_TRY)
    assert.deepEqual(second, { alerts: [], failure: null })
  })

  test('T-FUL-113 a key the courier refuses on a suspended account raises an alert at each poll, and the account stays suspended', async ({
    assert,
  }) => {
    const { accountId } = await booked()
    await db.from('logistics_accounts').where('id', accountId).update({ status: 'suspended' })
    courier.script.statusErrors.set(accountId, {
      code: 'auth_failed',
      httpStatus: 401,
      fields: [],
      retryable: false,
    })
    const said = {
      alerts: [
        {
          event: 'alert',
          alert: 'courier.poll_failed',
          account_id: accountId,
          code: 'auth_failed',
        },
      ],
      failure: null,
    }
    assert.deepEqual(await pollAlerts(FIRST_TRY), said)
    assert.deepEqual(await pollAlerts(FIRST_TRY), said)
    assert.equal(await pick(accountRow(accountId), 'status'), 'suspended')
  })

  test('T-FUL-113 a parcel without a status is said once for a poll that is tried again', async ({
    assert,
  }) => {
    const lost = await onItsWay()
    const broken = await booked()
    courier.script.statusErrors.set(broken.accountId, {
      code: 'timeout',
      httpStatus: null,
      fields: [],
      retryable: false,
    })
    const first = await pollAlerts(FIRST_TRY)
    assert.instanceOf(first.failure, Error)
    assert.deepEqual(first.alerts, [])
    const last = await pollAlerts(LAST_TRY)
    assert.isNull(last.failure)
    assert.deepEqual(last.alerts, [
      {
        event: 'alert',
        alert: 'courier.poll_failed',
        account_id: broken.accountId,
        code: 'timeout',
      },
      unanswered(lost),
    ])
  })

  test('T-FUL-113 a courier that does not answer is asked again, and raises an alert after the last try', async ({
    assert,
  }) => {
    const silent = await booked()
    const healthy = await booked()
    courier.script.statuses.set(healthy.externalId, 'Pickup Complete')
    courier.script.statusErrors.set(silent.accountId, {
      code: 'timeout',
      httpStatus: null,
      fields: [],
      retryable: false,
    })
    const first = await pollAlerts(FIRST_TRY)
    assert.instanceOf(first.failure, Error)
    assert.deepEqual(first.alerts, [])
    // What the others answered is kept before the job is tried again.
    assert.lengthOf(
      await db.from('courier_events').where({ shipment_id: healthy.shipmentId, source: 'poll' }),
      1
    )

    const last = await pollAlerts(LAST_TRY)
    assert.isNull(last.failure)
    assert.deepEqual(last.alerts, [
      {
        event: 'alert',
        alert: 'courier.poll_failed',
        account_id: silent.accountId,
        code: 'timeout',
      },
    ])
    assert.equal(await pick(accountRow(silent.accountId), 'status'), 'active')
  })

  test('T-FUL-113 a parcel the courier gives no status for raises an alert once it is on its way', async ({
    assert,
  }) => {
    const world = await onItsWay()
    const { alerts, failure } = await pollAlerts(FIRST_TRY)
    assert.isNull(failure)
    assert.deepEqual(alerts, [unanswered(world)])
  })

  // Nepal Can Move is reported to leave parcels that wait for their pickup out of this answer.
  test('T-FUL-113 a parcel that waits for its pickup raises none until it has waited 3 days', async ({
    assert,
  }) => {
    const world = await booked()
    const bookedAgo = (interval: string) =>
      db
        .from('shipments')
        .where('id', world.shipmentId)
        .update({ booked_at: db.raw('now() - ?::interval', [interval]) })
    assert.deepEqual(await pollAlerts(FIRST_TRY), { alerts: [], failure: null })
    await bookedAgo('71 hours')
    assert.deepEqual(await pollAlerts(FIRST_TRY), { alerts: [], failure: null })
    await bookedAgo('73 hours')
    assert.deepEqual(await pollAlerts(FIRST_TRY), { alerts: [unanswered(world)], failure: null })
  })
})
