import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import {
  courierWorld,
  fakeCourier,
  RECIPIENT,
  type CourierWorld,
  type FakeCourier,
} from '#tests/support/courier'
import { key, member, send, signIn, statusOf } from '#tests/support/courier_http'
import { queued, useJobBoss } from '#tests/support/jobs'
import { captureLogs } from '#tests/support/logs'
import {
  commentRows,
  parcelWithCourier,
  teamNote,
  waitingComment,
} from '#tests/support/order_comments'

/*
 * The comments on a shop order over the JSON API (docs/06 §6.3, §13.5; docs/05 §6.3 "Comments";
 * 01 FR-SHOP-017; vendor workspace part V4b): `listShopOrderComments` and `addShopOrderComment` ⚷,
 * both proposed. Who may call them is T-SEC-030's matrix (seller_route_matrix.spec.ts); what the
 * courier gets of them is T-FUL-117 and T-FUL-118 (courier_comments.spec.ts).
 *
 * - T-ORD-121: a note for the team is the default, on an order with or without a parcel; a comment
 *   for the courier waits to be posted and its job is sent, and is refused without a parcel that
 *   the courier has, or when it says only "cancel"; the key; the closed body and query; the list
 *   newest first, its filter and its pages; the author by role, never by name; the words only for
 *   who may read the recipient's contact, and for nobody once that has closed (T-SEC-033); nothing
 *   of another shop's order (T-SEC-001); no words in the logs or beside the key.
 */
const comments = (world: CourierWorld, slug = world.slug) =>
  `/api/v1/seller/shops/${slug}/orders/${world.shopOrder.number}/comments`
const withKey = () => ({ 'Idempotency-Key': key() })
const JOB = 'orders.sync_courier_comments'

type Item = {
  id: string
  audience: string
  kind: string
  author: { type: string; role: string | null }
  courier_name: string | null
  body: string | null
  posting: string | null
  written_at: string
}

const jobsOf = async (world: CourierWorld) => {
  const jobs = await queued<{ shipment_id: string; shop_id: string }>(JOB)
  return jobs.filter((job) => job.data.shipment_id === world.shipmentId)
}

test.group('T-ORD-121 the comments on an order', (group) => {
  let courier: FakeCourier
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    courier = fakeCourier()
    return () => courier.restore()
  })

  async function signedIn(options: Parameters<typeof parcelWithCourier>[0] = {}) {
    const world = await parcelWithCourier(options)
    const owner = await signIn(world.ownerId)
    const add = (body: unknown, headers: Record<string, string> = withKey()) =>
      send(owner, 'POST', comments(world), body, headers)
    const list = async (query = '') => {
      const response = await send(owner, 'GET', `${comments(world)}${query}`)
      if (response.status !== 200) throw new Error(`listShopOrderComments: ${response.text}`)
      return response.body as {
        data: Item[]
        meta: Record<string, unknown> & { next_cursor: string | null }
      }
    }
    return { world, owner, add, list }
  }

  test('T-ORD-121 a comment is for the team unless it says otherwise, and nothing is sent for it', async ({
    assert,
  }) => {
    const { world, add, list } = await signedIn()
    const response = await add({ body: '  Gift: hide the price  ' })
    assert.equal(response.status, 201, response.text)
    const [row] = await commentRows(world)
    assert.include(row, {
      audience: 'team',
      author_type: 'shop',
      author_user_id: world.ownerId,
      body: 'Gift: hide the price',
      posting_state: null,
    })
    assert.deepEqual(response.body.data, {
      id: row.id,
      audience: 'team',
      posting: null,
      written_at: row.written_at.toISOString(),
    })
    assert.lengthOf(await jobsOf(world), 0)
    assert.lengthOf(courier.calls, 0)
    const { data, meta } = await list()
    assert.deepEqual(data, [
      {
        id: row.id,
        audience: 'team',
        kind: 'comment',
        author: { type: 'shop', role: 'you' },
        courier_name: null,
        body: 'Gift: hide the price',
        posting: null,
        written_at: row.written_at.toISOString(),
      },
    ])
    assert.include(meta, { words_hidden: false, shared_with: 'Nepal Can Move' })
  })

  test('T-ORD-121 a comment for the courier waits, and its job is sent with it', async ({
    assert,
  }) => {
    const { world, add, list } = await signedIn()
    const response = await add({ audience: 'courier', body: 'Please call before noon' })
    assert.equal(response.status, 201, response.text)
    assert.include(response.body.data, { audience: 'courier', posting: 'pending' })
    // The answer is kept with its key, so it never holds the words (06 §7.5).
    assert.notInclude(response.text, 'before noon')
    const [row] = await commentRows(world)
    assert.include(row, { audience: 'courier', posting_state: 'pending', external_id: null })
    assert.isNull(row.post_attempted_at)
    const jobs = await jobsOf(world)
    assert.lengthOf(jobs, 1)
    assert.equal(jobs[0].data.shop_id, world.shopId)
    // Nothing is posted by the request itself.
    assert.lengthOf(courier.calls, 0)
    // The next one is folded into the job that waits.
    assert.equal(await statusOf(add({ audience: 'courier', body: 'Second' })), 201)
    assert.lengthOf(await jobsOf(world), 1)
    const { data } = await list()
    assert.deepEqual(
      data.map((item) => [item.body, item.posting]),
      [
        ['Second', 'pending'],
        ['Please call before noon', 'pending'],
      ]
    )
  })

  test('T-ORD-121 without a parcel the courier has, only the team can read a comment: {label}')
    .with([
      { label: 'a parcel that is not booked', booked: false, change: null },
      { label: 'a booking the courier has not answered', booked: false, change: 'unanswered' },
      { label: 'a cancelled parcel', booked: true, change: 'cancelled' },
      { label: 'an account that is switched off', booked: true, change: 'disabled' },
    ])
    .run(async ({ assert }, { booked, change }) => {
      const world = booked
        ? await parcelWithCourier()
        : await courierWorld(change === 'unanswered' ? {} : { mode: 'manual' })
      if (change === 'disabled') {
        await db
          .from('logistics_accounts')
          .where('id', world.accountId)
          .update({ status: 'disabled', disabled_at: db.raw('now()'), credentials_enc: null })
      } else if (change === 'unanswered') {
        await db
          .from('shipments')
          .where('id', world.shipmentId)
          .update({
            status: 'booking_requested',
            logistics_account_id: world.accountId,
            pickup_address_id: world.addressId,
            merchant_reference: `${world.shopOrder.number}-S1`,
            cod_amount_minor: 110000,
          })
      } else if (change === 'cancelled') {
        await db
          .from('shipments')
          .where('id', world.shipmentId)
          .update({ status: 'cancelled', cancelled_at: db.raw('now()') })
      }
      const owner = await signIn(world.ownerId)
      const add = (body: unknown) => send(owner, 'POST', comments(world), body, withKey())
      const refused = await add({ audience: 'courier', body: 'Hello' })
      assert.equal(refused.status, 409, refused.text)
      assert.equal(refused.body.code, 'INVALID_STATE_TRANSITION')
      assert.lengthOf(await commentRows(world), 0)
      assert.lengthOf(await jobsOf(world), 0)
      const listed = await send(owner, 'GET', comments(world))
      assert.isNull(listed.body.meta.shared_with)
      const note = await add({ body: 'For us' })
      assert.equal(note.status, 201, note.text)
    })

  test('T-ORD-121 words the courier cancels a parcel on are not a comment for it', async ({
    assert,
  }) => {
    const { world, add } = await signedIn()
    for (const body of ['cancel', ' Cancel. ', 'CANCEL!!']) {
      const refused = await add({ audience: 'courier', body })
      assert.equal(refused.status, 422, body)
      assert.deepInclude(refused.body.errors[0], { field: 'body', code: 'use_cancel_booking' })
    }
    assert.lengthOf(await commentRows(world), 0)
    // In a sentence, or for the team, it is only a word.
    assert.equal(await statusOf(add({ audience: 'courier', body: 'Do not cancel this' })), 201)
    assert.equal(await statusOf(add({ body: 'cancel' })), 201)
  })

  test('T-ORD-121 the key is required, the same key writes once, and its answer holds no words', async ({
    assert,
  }) => {
    const { world, add } = await signedIn()
    const body = { body: 'Only once, 9800000001' }
    assert.equal(await statusOf(add(body, {})), 400)
    const headers = withKey()
    const first = await add(body, headers)
    const again = await add(body, headers)
    assert.equal(first.status, 201)
    assert.deepEqual(again.body, first.body)
    assert.lengthOf(await commentRows(world), 1)
    const other = await add({ body: 'Something else' }, headers)
    assert.equal(other.status, 422)
    assert.equal(other.body.code, 'IDEMPOTENCY_KEY_REUSED')
    const kept = await db.from('idempotency_keys').where('operation', 'addShopOrderComment')
    assert.isAbove(kept.length, 0)
    assert.notInclude(JSON.stringify(kept), 'Only once')
  })

  test('T-ORD-121 what the operations refuse', async ({ assert }) => {
    const { owner, world, add } = await signedIn()
    for (const [body, field, code] of [
      [{}, 'body', 'required'],
      [{ body: '   ' }, 'body', 'required'],
      [{ body: 'x'.repeat(501) }, 'body', 'max_length'],
      [{ body: 'x', audience: 'customer' }, 'audience', 'enum'],
      [{ body: 'x', shop_id: world.shopId }, 'shop_id', 'unknown_field'],
      [{ body: 'x', author_user_id: world.ownerId }, 'author_user_id', 'unknown_field'],
    ] as const) {
      const refused = await add(body)
      assert.equal(refused.status, 422, refused.text)
      assert.deepInclude(refused.body.errors[0], { field, code })
    }
    assert.equal(await statusOf(add({ body: 'ठ'.repeat(500) })), 201)
    for (const query of ['?audience=customer', '?sort=written_at', '?cursor=x', '?limit=0']) {
      const refused = await send(owner, 'GET', `${comments(world)}${query}`)
      assert.equal(refused.status, 400, query)
      assert.equal(refused.body.code, 'INVALID_QUERY_PARAMETER', query)
    }
  })

  test('T-ORD-121 the list is newest first, by audience, in pages that never repeat', async ({
    assert,
  }) => {
    const { world, add, list } = await signedIn()
    for (const [body, audience] of [
      ['one', 'team'],
      ['two', 'courier'],
      ['three', 'team'],
      ['four', 'team'],
    ]) {
      assert.equal(await statusOf(add({ body, audience })), 201)
    }
    // Two of one moment keep an order.
    const [, , three, four] = await commentRows(world)
    assert.isBelow(three.written_at.getTime(), four.written_at.getTime() + 1)
    const words = (items: Item[]) => items.map((item) => item.body)
    const whole = await list()
    assert.deepEqual(words(whole.data), ['four', 'three', 'two', 'one'])
    const seen: (string | null)[] = []
    let cursor: string | null = null
    do {
      const page: Awaited<ReturnType<typeof list>> = await list(
        `?limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`
      )
      seen.push(...words(page.data))
      cursor = page.meta.next_cursor
    } while (cursor && seen.length < 10)
    assert.deepEqual(seen, ['four', 'three', 'two', 'one'])
    const team = await list('?audience=team')
    assert.deepEqual(words(team.data), ['four', 'three', 'one'])
    const shared = await list('?audience=courier')
    assert.deepEqual(words(shared.data), ['two'])
  })

  test('T-ORD-121 the author is a role, and the courier has no name', async ({ assert }) => {
    const { world, add, list } = await signedIn()
    const fulfiller = await member(world.shopId, 'order_fulfiller')
    const colleague = await signIn(fulfiller)
    const packed = await send(colleague, 'POST', comments(world), { body: 'Packed' }, withKey())
    assert.equal(packed.status, 201, packed.text)
    await add({ body: 'Thanks' })
    await db.table('shop_order_comments').insert([
      {
        shop_id: world.shopId,
        shop_order_id: world.shopOrder.id,
        shipment_id: world.shipmentId,
        audience: 'courier',
        author_type: 'courier',
        body: 'Customer not at home',
        external_id: '1',
      },
      {
        shop_id: world.shopId,
        shop_order_id: world.shopOrder.id,
        shipment_id: world.shipmentId,
        audience: 'courier',
        author_type: 'shop',
        body: 'Written in the portal',
        external_id: '2',
      },
      // What "Cancel booking" posts, as the courier's list gives it back; and its staff's word.
      {
        shop_id: world.shopId,
        shop_order_id: world.shopOrder.id,
        shipment_id: world.shipmentId,
        audience: 'courier',
        author_type: 'shop',
        body: 'cancel',
        external_id: '3',
      },
      {
        shop_id: world.shopId,
        shop_order_id: world.shopOrder.id,
        shipment_id: world.shipmentId,
        audience: 'courier',
        author_type: 'courier',
        body: 'Cancel',
        external_id: '4',
      },
    ])
    const by = (items: Item[]) =>
      Object.fromEntries(items.map((item) => [item.body, [item.author.type, item.author.role]]))
    const { data } = await list()
    assert.deepEqual(by(data), {
      'Packed': ['shop', 'order_fulfiller'],
      'Thanks': ['shop', 'you'],
      'Customer not at home': ['courier', null],
      'Written in the portal': ['shop', null],
      'cancel': ['shop', null],
      'Cancel': ['courier', null],
    })
    const kinds = (items: Item[]) =>
      items.filter((item) => item.kind !== 'comment').map((item) => [item.kind, item.body])
    assert.deepEqual(kinds(data), [['cancellation_request', 'cancel']])
    // Who could read it: the courier of the parcel, by name, or nobody outside the team.
    assert.deepEqual(Object.fromEntries(data.map((item) => [item.body, item.courier_name])), {
      'Packed': null,
      'Thanks': null,
      'Customer not at home': 'Nepal Can Move',
      'Written in the portal': 'Nepal Can Move',
      'cancel': 'Nepal Can Move',
      'Cancel': 'Nepal Can Move',
    })
    const theirs = await send(colleague, 'GET', comments(world))
    assert.deepInclude(by(theirs.body.data), { Packed: ['shop', 'you'], Thanks: ['shop', 'owner'] })
    await db
      .from('shop_memberships')
      .where('user_id', fulfiller)
      .update({ status: 'removed', removed_at: db.raw('now()') })
    const after = await list()
    assert.deepInclude(by(after.data), { Packed: ['shop', 'former_member'] })
    // Nor is someone the shop has no membership of anybody else: not the owner, not DripNepal.
    await db.from('shop_memberships').where('user_id', fulfiller).delete()
    const gone = await list()
    assert.deepInclude(by(gone.data), { Packed: ['shop', 'former_member'] })
  })

  test('T-ORD-121 the words are for who may read the contact, and for nobody once that has closed [T-SEC-033]', async ({
    assert,
  }) => {
    const { world, list } = await signedIn()
    await teamNote(world, `Call ${RECIPIENT.phone}`)
    const viewer = await signIn(await member(world.shopId, 'viewer'))
    const hidden = await send(viewer, 'GET', comments(world))
    assert.equal(hidden.status, 200, hidden.text)
    assert.lengthOf(hidden.body.data, 1)
    assert.isNull(hidden.body.data[0].body)
    assert.isTrue(hidden.body.meta.words_hidden)
    assert.notInclude(hidden.text, RECIPIENT.digits)
    const open = await list()
    assert.isFalse(open.meta.words_hidden)
    // That the courier was asked to cancel is no secret of the words.
    await db.table('shop_order_comments').insert({
      shop_id: world.shopId,
      shop_order_id: world.shopOrder.id,
      shipment_id: world.shipmentId,
      audience: 'courier',
      author_type: 'shop',
      body: 'cancel',
      external_id: '3',
    })
    const asked = await send(viewer, 'GET', comments(world))
    assert.deepEqual(
      asked.body.data.map((item: Item) => [item.kind, item.body]),
      [
        ['cancellation_request', null],
        ['comment', null],
      ]
    )

    await db
      .from('shop_orders')
      .where('id', world.shopOrder.id)
      .update({
        status: 'completed',
        completed_at: db.raw(`now() - interval '91 days'`),
      })
    const closed = await list()
    assert.isTrue(closed.data.every((item) => item.body === null))
    assert.isTrue(closed.meta.words_hidden)
  })

  test('T-ORD-121 another shop reads and writes nothing of it, as of an order that is not there [T-SEC-001]', async ({
    assert,
  }) => {
    const { world } = await signedIn()
    await teamNote(world, 'Ours alone')
    const other = await parcelWithCourier()
    const stranger = await signIn(other.ownerId)
    const path = comments(world, other.slug)
    const missing = path.replace(world.shopOrder.number, 'DN-ZZZZZZZ-1')
    const withoutId = (body: Record<string, unknown>) => ({ ...body, request_id: null })
    for (const method of ['GET', 'POST']) {
      const body = method === 'POST' ? { body: 'Hello' } : undefined
      const theirs = await send(stranger, method, path, body, withKey())
      const nothing = await send(stranger, method, missing, body, withKey())
      assert.equal(theirs.status, 404, theirs.text)
      assert.deepEqual(withoutId(theirs.body), withoutId(nothing.body))
    }
    assert.lengthOf(await commentRows(world), 1)
    assert.lengthOf(await commentRows(other), 0)
  })

  test('T-ORD-121 no comment is written to the logs', async ({ assert }) => {
    const { add, list, world } = await signedIn()
    await waitingComment(world, 'secret words of a comment')
    const lines = await captureLogs(async () => {
      await add({ audience: 'courier', body: 'secret words of a comment' })
      await add({ body: 'secret words of a comment' })
      await add({ audience: 'nobody', body: 'secret words of a comment' })
      await list()
    })
    assert.notInclude(JSON.stringify(lines), 'secret words')
  })
})
