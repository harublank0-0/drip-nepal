import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { activeShop, courierWorld, fakeCourier, type FakeCourier } from '#tests/support/courier'
import { send, signIn } from '#tests/support/courier_http'
import { useJobBoss } from '#tests/support/jobs'

/*
 * T-SHOP-118 (docs/06 §13.8, 07 §5.5): the optional location pin of a pickup
 * address. Stored encrypted, returned to the shop's own shipping members,
 * kept when an edit leaves it out, dropped when the address moves.
 */

const PIN = { latitude: 27.715412, longitude: 85.312178, accuracy_m: 14, near: 'Chhetrapati' }
const ADDRESS = {
  contact_name: 'Sita Fixture Rai',
  contact_phone: '9812345678',
  province_code: '3',
  district_code: '306',
  local_level_code: '30608',
  ward_no: 4,
  area_tole: 'Fixture Tole',
  street_landmark: null,
}

const pinOf = async (addressId: string) => {
  const row = await db.from('shop_addresses').where('id', addressId).first()
  return row.location_pin_enc as string | null
}

async function shopBrowser() {
  const shop = await activeShop()
  const browser = await signIn(shop.ownerId)
  const base = `/api/v1/seller/shops/${shop.slug}`
  return { ...shop, browser, base }
}

test.group('T-SHOP-118 the location pin of a pickup address', () => {
  test('T-SHOP-118 a pin is saved encrypted and read back by the shop, and null removes it', async ({
    assert,
  }) => {
    const { browser, base } = await shopBrowser()
    const added = await send(browser, 'POST', `${base}/pickup-addresses`, {
      ...ADDRESS,
      location: PIN,
    })
    assert.equal(added.status, 201, added.text)
    assert.deepEqual(added.body.data.location, PIN)
    const stored = await pinOf(added.body.data.id)
    assert.isNotNull(stored)
    assert.notInclude(stored!, '27.7')

    const read = await send(browser, 'GET', `${base}/logistics`)
    assert.deepEqual(read.body.data.pickup_addresses[0].location, PIN)

    const removed = await send(browser, 'PATCH', `${base}/pickup-addresses/${added.body.data.id}`, {
      ...ADDRESS,
      location: null,
    })
    assert.equal(removed.status, 200, removed.text)
    assert.isNull(removed.body.data.location)
    assert.isNull(await pinOf(added.body.data.id))
  })

  test('T-SHOP-118 an edit that leaves the pin out keeps it, unless the address moved', async ({
    assert,
  }) => {
    const { browser, base } = await shopBrowser()
    const added = await send(browser, 'POST', `${base}/pickup-addresses`, {
      ...ADDRESS,
      location: PIN,
    })
    const path = `${base}/pickup-addresses/${added.body.data.id}`

    const renamed = await send(browser, 'PATCH', path, { ...ADDRESS, label: 'Workshop' })
    assert.deepEqual(renamed.body.data.location, PIN)

    const moved = await send(browser, 'PATCH', path, { ...ADDRESS, ward_no: 5 })
    assert.isNull(moved.body.data.location)
    // The audit row names the pin that the move dropped, never its value.
    const audit = await db
      .from('audit_logs')
      .where({ subject_id: added.body.data.id, action: 'shop_address.update' })
      .orderBy('occurred_at', 'desc')
      .orderBy('id', 'desc')
      .firstOrFail()
    assert.include(audit.changes.changed, 'location_pin_enc')
    assert.notInclude(JSON.stringify(audit.changes), '27.7')

    const again = await send(browser, 'PATCH', path, { ...ADDRESS, ward_no: 6, location: PIN })
    assert.deepEqual(again.body.data.location, PIN)
  })

  test('T-SHOP-118 a pin outside Nepal, or sent without the address, is refused', async ({
    assert,
  }) => {
    const { browser, base } = await shopBrowser()
    const outside = await send(browser, 'POST', `${base}/pickup-addresses`, {
      ...ADDRESS,
      location: { ...PIN, latitude: 51.5 },
    })
    assert.equal(outside.status, 422, outside.text)

    const added = await send(browser, 'POST', `${base}/pickup-addresses`, ADDRESS)
    assert.isNull(added.body.data.location)
    const alone = await send(browser, 'PATCH', `${base}/pickup-addresses/${added.body.data.id}`, {
      location: PIN,
    })
    assert.equal(alone.status, 422, alone.text)
  })
})

test.group('T-SHOP-118 the pin of an address a parcel has left from', (group) => {
  let courier: FakeCourier
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    courier = fakeCourier()
    return () => courier.restore()
  })

  test('T-SHOP-118 the copy of a referenced address keeps the pin', async ({ assert }) => {
    const world = await courierWorld()
    const browser = await signIn(world.ownerId)
    const base = `/api/v1/seller/shops/${world.slug}`
    const path = `${base}/pickup-addresses/${world.addressId}`
    const address = { ...ADDRESS, local_level_code: '30608', ward_no: 10, area_tole: 'Thamel' }
    const pinned = await send(browser, 'PATCH', path, { ...address, location: PIN })
    assert.equal(pinned.status, 200, pinned.text)
    // The booking form's list of pickup addresses carries no pin, for any role that books.
    const options = await send(
      browser,
      'GET',
      `${base}/orders/${world.shopOrder.number}/courier-booking-options`
    )
    assert.equal(options.status, 200, options.text)
    assert.lengthOf(options.body.data.pickup_addresses, 1)
    assert.notProperty(options.body.data.pickup_addresses[0], 'location')
    const booking = await send(
      browser,
      'POST',
      `${base}/orders/${world.shopOrder.number}/courier-booking`,
      {
        account_id: world.accountId,
        pickup_address_id: world.addressId,
        service_code: 'Door2Door',
        origin_branch_id: world.originBranchId,
        destination_branch_id: world.destinationBranchId,
      },
      { 'Idempotency-Key': crypto.randomUUID() }
    )
    assert.equal(booking.status, 200, booking.text)
    const edited = await send(browser, 'PATCH', path, { ...address, label: 'Workshop' })
    assert.equal(edited.status, 200, edited.text)
    assert.notEqual(edited.body.data.id, world.addressId)
    assert.deepEqual(edited.body.data.location, PIN)
  })
})
