import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { courierCallbackToken } from '#modules/logistics/actions/courier_calls'
import { forCourier } from '#modules/logistics/providers/courier_provider'
import type { CourierError } from '#modules/logistics/providers/courier_provider'
import {
  pollCourierComments,
  POSTS_PER_RUN,
  RetryableCommentSync,
  syncCourierCommentsJob,
} from '#modules/orders/jobs/sync_courier_comments'
import { fakeCourier, type FakeCourier } from '#tests/support/courier'
import { key, send, serverUrl, signIn, statusOf } from '#tests/support/courier_http'
import { queued, useJobBoss } from '#tests/support/jobs'
import { captureLogs } from '#tests/support/logs'
import {
  commentRows,
  inCourierList,
  parcelWithCourier,
  teamNote,
  waitingComment,
  type CommentedParcel,
} from '#tests/support/order_comments'
import { refused } from '#tests/support/schema_rows'

/*
 * The comments between a shop and its courier (docs/05 §6.3 "Comments", docs/03 §9; vendor
 * workspace part V4b). The courier is scripted, and its list grows by what is posted, as NCM's.
 *
 * - T-FUL-117: a note for the team never reaches the courier. The adapter takes only what
 *   `forCourier` made, which refuses a note; the database refuses to turn one into a comment for
 *   the courier, or to give it a post; and with notes on the order, written over the API among
 *   comments for the courier, neither job hands one of their words to the courier.
 * - T-FUL-118: `orders.sync_courier_comments` reads before it posts; keeps what is new once; knows
 *   its own comments again, however a post ended; tries again, and gives up after an hour or at
 *   once when another try cures nothing; `orders.poll_courier_comments` finds the parcels no
 *   callback told of; a callback sends the job and stores nothing of its body.
 */
const JOB = 'orders.sync_courier_comments'
const TRY = { requestId: null }

const failure = (values: Partial<CourierError> = {}): CourierError => ({
  code: 'timeout',
  httpStatus: null,
  fields: [],
  retryable: false,
  ...values,
})
const REFUSED = failure({ code: 'auth_failed', httpStatus: 401 })

const sync = (world: CommentedParcel, options?: { windowSeconds: number }) =>
  syncCourierCommentsJob({ shipment_id: world.shipmentId, shop_id: world.shopId }, TRY, options)

// The minute a retry waits, for the comments tried so far.
const aMinuteLater = (world: CommentedParcel) =>
  db
    .from('shop_order_comments')
    .where('shop_order_id', world.shopOrder.id)
    .whereNotNull('post_attempted_at')
    .update({ post_attempted_at: db.raw("post_attempted_at - interval '1 minute'") })

async function rowsOf(world: CommentedParcel) {
  const rows = await commentRows(world)
  return rows.map((row) => [row.body, row.author_type, row.posting_state, row.external_id])
}

const jobsOf = async (world: CommentedParcel) => {
  const jobs = await queued<{ shipment_id: string }>(JOB)
  return jobs.filter((job) => job.data.shipment_id === world.shipmentId).length
}

// Whether the run asks to be tried again; any other error is the test's to see.
async function asksAgain(run: Promise<unknown>) {
  try {
    await run
    return false
  } catch (error) {
    if (error instanceof RetryableCommentSync) return true
    throw error
  }
}

function useCourier(group: Parameters<Parameters<typeof test.group>[1]>[0]) {
  const held = { courier: null as unknown as FakeCourier }
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.setup(() => {
    held.courier = fakeCourier()
    return () => held.courier.restore()
  })
  return held
}

test.group('T-FUL-117 a note for the team stays with the team', (group) => {
  const held = useCourier(group)

  test('T-FUL-117 only a comment for the courier can be made ready for it', ({ assert }) => {
    assert.equal(forCourier({ audience: 'courier', body: 'Hello' }).body, 'Hello')
    for (const audience of ['team', '', 'Courier', 'everyone']) {
      assert.throws(() => forCourier({ audience, body: 'Ours' }), /not for the courier/)
    }
  })

  test('T-FUL-117 the database keeps a note a note', async ({ assert }) => {
    const world = await parcelWithCourier()
    const id = await teamNote(world, 'Customer is a friend, no discount')
    const change = (values: Record<string, unknown>) =>
      refused(
        assert,
        (trx) => trx.from('shop_order_comments').where('id', id).update(values),
        { code: 'P0001' },
        JSON.stringify(values)
      )
    await change({ audience: 'courier' })
    await change({
      audience: 'courier',
      shipment_id: world.shipmentId,
      posting_state: 'pending',
    })
    await change({ shipment_id: world.shipmentId })
    await change({ body: 'Other words' })
    await change({ author_user_id: null })
    for (const values of [
      { posting_state: 'failed' },
      { external_id: '1' },
      { post_attempted_at: new Date() },
    ]) {
      await refused(
        assert,
        (trx) => trx.from('shop_order_comments').where('id', id).update(values),
        { code: '23514', constraint: 'shop_order_comments_team_check' },
        JSON.stringify(values)
      )
    }
  })

  test('T-FUL-117 no job hands the courier a word of the notes among the comments', async ({
    assert,
  }) => {
    const { courier } = held
    const world = await parcelWithCourier()
    const owner = await signIn(world.ownerId)
    const add = (body: unknown) =>
      send(
        owner,
        'POST',
        `/api/v1/seller/shops/${world.slug}/orders/${world.shopOrder.number}/comments`,
        body,
        { 'Idempotency-Key': key() }
      )
    for (const body of [
      { body: 'zebra one' },
      { audience: 'courier', body: 'Please call first' },
      { audience: 'team', body: 'zebra two' },
      { audience: 'courier', body: 'Second floor' },
      { body: 'zebra three' },
    ]) {
      assert.equal(await statusOf(add(body)), 201)
    }
    await sync(world)
    await pollCourierComments(null, 0, 0)
    await sync(world)
    const posts = courier.calls.filter((call) => call.method === 'postComment')
    assert.deepEqual(
      posts.map((call) => call.args),
      [
        { externalShipmentId: world.externalId, body: 'Please call first' },
        { externalShipmentId: world.externalId, body: 'Second floor' },
      ]
    )
    assert.notInclude(JSON.stringify(courier.calls), 'zebra')
    const notes = await db
      .from('shop_order_comments')
      .where({ shop_order_id: world.shopOrder.id, audience: 'team' })
    assert.lengthOf(notes, 3)
    for (const note of notes) {
      assert.include(note, { shipment_id: null, posting_state: null, external_id: null })
    }
  })
})

test.group('T-FUL-118 the comments between the shop and the courier', (group) => {
  const held = useCourier(group)

  test('T-FUL-118 the list is read before a comment is posted, and the next read settles it', async ({
    assert,
  }) => {
    const { courier } = held
    const world = await parcelWithCourier()
    await waitingComment(world, 'Please call first')
    courier.script.comments.set(world.externalId, [
      inCourierList('501', 'Customer not reachable', { secondsAgo: 300 }),
    ])
    assert.equal(await sync(world), 'in_step')
    assert.deepEqual(
      courier.calls.map((call) => call.method),
      ['listComments', 'postComment']
    )
    assert.deepEqual(await rowsOf(world), [
      ['Customer not reachable', 'courier', null, '501'],
      ['Please call first', 'shop', 'posted', null],
    ])
    const parcel = await db.from('shipments').where('id', world.shipmentId).firstOrFail()
    assert.isNotNull(parcel.comments_read_at)
    // The shop's own comment comes back in the list: it is the same one, now with its ID.
    await sync(world)
    await sync(world)
    const [, mine] = await rowsOf(world)
    assert.deepEqual(mine.slice(0, 3), ['Please call first', 'shop', 'posted'])
    assert.isNotNull(mine[3])
    assert.lengthOf(await rowsOf(world), 2)
    assert.lengthOf(
      courier.calls.filter((call) => call.method === 'postComment'),
      1
    )
  })

  test('T-FUL-118 a comment written in the courier’s portal is the shop’s, without a member', async ({
    assert,
  }) => {
    const { courier } = held
    const world = await parcelWithCourier()
    courier.script.comments.set(world.externalId, [
      inCourierList('601', 'From the portal', { byShop: true, secondsAgo: 60 }),
    ])
    await sync(world)
    const [row] = await commentRows(world)
    assert.include(row, {
      author_type: 'shop',
      author_user_id: null,
      posting_state: null,
      external_id: '601',
    })
  })

  test('T-FUL-118 a post without a clear answer is found in the list and not sent twice', async ({
    assert,
  }) => {
    const { courier } = held
    const world = await parcelWithCourier()
    await waitingComment(world, 'Ring  the\nbell')
    courier.script.posts = ['lost']
    assert.isTrue(await asksAgain(sync(world)))
    assert.deepEqual(await rowsOf(world), [['Ring  the\nbell', 'shop', 'pending', null]])
    // The courier keeps the words its own way.
    const [kept] = courier.script.comments.get(world.externalId)!
    courier.script.comments.set(world.externalId, [{ ...kept, body: 'Ring the bell' }])
    assert.isFalse(await asksAgain(sync(world)))
    assert.deepEqual(await rowsOf(world), [['Ring  the\nbell', 'shop', 'posted', kept.externalId]])
    assert.lengthOf(
      courier.calls.filter((call) => call.method === 'postComment'),
      1
    )
  })

  test('T-FUL-118 a post that did not arrive is sent again', async ({ assert }) => {
    const { courier } = held
    const world = await parcelWithCourier()
    await waitingComment(world, 'Ring the bell')
    courier.script.posts = [
      { outcome: 'unknown', error: failure() },
      { outcome: 'refused', error: failure({ code: 'rate_limited', httpStatus: 429 }) },
    ]
    assert.isTrue(await asksAgain(sync(world)))
    const [tried] = await commentRows(world)
    assert.isNotNull(tried.post_attempted_at)
    await aMinuteLater(world)
    assert.isTrue(await asksAgain(sync(world)))
    assert.isFalse(await asksAgain(sync(world)))
    const rows = await rowsOf(world)
    assert.deepEqual(rows[0].slice(0, 3), ['Ring the bell', 'shop', 'posted'])
  })

  test('T-FUL-118 another job right after a post without a clear answer sends nothing', async ({
    assert,
  }) => {
    const { courier } = held
    const world = await parcelWithCourier()
    await waitingComment(world, 'Ring the bell', 20)
    await waitingComment(world, 'Second floor', 10)
    courier.script.posts = [{ outcome: 'unknown', error: failure() }]
    assert.isTrue(await asksAgain(sync(world)))
    const posts = () => courier.calls.filter((call) => call.method === 'postComment').length
    // The courier's list does not show it yet, which says nothing. The next one waits its turn.
    assert.equal(await sync(world), 'waits_for_an_answer')
    assert.equal(posts(), 1)
    await aMinuteLater(world)
    assert.equal(await sync(world), 'in_step')
    assert.equal(posts(), 3)
    const rows = await rowsOf(world)
    assert.deepEqual(
      rows.map((row) => [row[0], row[2]]),
      [
        ['Ring the bell', 'posted'],
        ['Second floor', 'posted'],
      ]
    )
  })

  test('T-FUL-118 a try that may have arrived is not forgotten when the next is refused: {label}')
    .with([
      { label: 'too many calls', code: 'rate_limited' as const, httpStatus: 429, state: 'pending' },
      { label: 'a refused key', code: 'auth_failed' as const, httpStatus: 401, state: 'unknown' },
      {
        label: 'words not taken',
        code: 'invalid_request' as const,
        httpStatus: 400,
        state: 'unknown',
      },
    ])
    .run(async ({ assert }, { code, httpStatus, state }) => {
      const { courier } = held
      const world = await parcelWithCourier()
      await waitingComment(world, 'Ring the bell', 20)
      courier.script.posts = [
        { outcome: 'unknown', error: failure() },
        { outcome: 'refused', error: failure({ code, httpStatus }) },
      ]
      assert.isTrue(await asksAgain(sync(world)))
      await aMinuteLater(world)
      const [first] = await commentRows(world)
      await asksAgain(sync(world))
      const [second] = await commentRows(world)
      assert.equal(second.posting_state, state)
      assert.deepEqual(second.post_attempted_at, first.post_attempted_at)
      if (state !== 'pending') return
      // Given up when its hour is over, it is still one that may be there.
      await sync(world, { windowSeconds: 0 })
      const [last] = await commentRows(world)
      assert.equal(last.posting_state, 'unknown')
    })

  test('T-FUL-118 the same words twice are two comments, each matched once', async ({ assert }) => {
    const { courier } = held
    const world = await parcelWithCourier()
    await waitingComment(world, 'Any news?', 20)
    await waitingComment(world, 'Any news?', 10)
    await sync(world)
    await sync(world)
    const rows = await commentRows(world)
    assert.deepEqual(
      rows.map((row) => row.posting_state),
      ['posted', 'posted']
    )
    assert.lengthOf(new Set(rows.map((row) => row.external_id)).values().toArray(), 2)
    assert.lengthOf(
      courier.calls.filter((call) => call.method === 'postComment'),
      2
    )
    // One from before the first was written is another comment: it is kept beside them.
    courier.script.comments
      .get(world.externalId)!
      .unshift(inCourierList('77', 'Any news?', { byShop: true, secondsAgo: 7200 }))
    await sync(world)
    assert.lengthOf(await commentRows(world), 3)
  })

  test('T-FUL-118 the same words from before a comment was written are not that comment', async ({
    assert,
  }) => {
    const { courier } = held
    const world = await parcelWithCourier()
    courier.script.comments.set(world.externalId, [
      inCourierList('70', 'Any news?', { byShop: true, secondsAgo: 7200 }),
    ])
    await waitingComment(world, 'Any news?', 20)
    assert.equal(await sync(world), 'in_step')
    // The old one stays what it is, and this one is sent.
    assert.deepEqual(await rowsOf(world), [
      ['Any news?', 'shop', null, '70'],
      ['Any news?', 'shop', 'posted', null],
    ])
    assert.lengthOf(
      courier.calls.filter((call) => call.method === 'postComment'),
      1
    )
  })

  test('T-FUL-118 a comment that is twice in the courier’s list is stored once', async ({
    assert,
  }) => {
    const { courier } = held
    const world = await parcelWithCourier()
    await waitingComment(world, 'Any news?', 20)
    await waitingComment(world, 'Any news?', 10)
    const once = inCourierList('70', 'Any news?', { byShop: true, secondsAgo: 5 })
    const theirs = inCourierList('71', 'Out today', { secondsAgo: 2 })
    courier.script.comments.set(world.externalId, [once, once, theirs, theirs])
    assert.equal(await sync(world), 'in_step')
    const rows = await rowsOf(world)
    assert.deepEqual(
      rows.map((row) => row[3]),
      ['70', null, '71']
    )
  })

  test('T-FUL-118 what waits on a cancelled parcel is given up, and its list is still read', async ({
    assert,
  }) => {
    const { courier } = held
    const world = await parcelWithCourier()
    await waitingComment(world, 'Deliver after five')
    await db
      .from('shipments')
      .where('id', world.shipmentId)
      .update({ status: 'cancelled', cancelled_at: db.raw('now()') })
    courier.script.comments.set(world.externalId, [inCourierList('80', 'Cancelled', {})])
    assert.equal(await sync(world), 'in_step')
    assert.deepEqual(
      courier.calls.map((call) => call.method),
      ['listComments']
    )
    const rows = await rowsOf(world)
    assert.sameDeepMembers(rows, [
      ['Deliver after five', 'shop', 'failed', null],
      ['Cancelled', 'courier', null, '80'],
    ])
  })

  test('T-FUL-118 a comment is given up after an hour: unknown when it may have arrived, else failed', async ({
    assert,
  }) => {
    const { courier } = held
    const world = await parcelWithCourier()
    const maybe = await waitingComment(world, 'Maybe there', 3700)
    await waitingComment(world, 'Never sent', 3650)
    await waitingComment(world, 'Still time', 3000)
    await db
      .from('shop_order_comments')
      .where('id', maybe)
      .update({ post_attempted_at: new Date() })
    assert.equal(await sync(world), 'in_step')
    const rows = await rowsOf(world)
    assert.deepEqual(
      rows.map((row) => [row[0], row[2]]),
      [
        ['Maybe there', 'unknown'],
        ['Never sent', 'failed'],
        ['Still time', 'posted'],
      ]
    )
    // It had arrived after all: the list says so.
    courier.script.comments
      .get(world.externalId)!
      .push(inCourierList('900', 'Maybe there', { byShop: true, secondsAgo: 3690 }))
    await sync(world)
    const [first] = await rowsOf(world)
    assert.deepEqual(first, ['Maybe there', 'shop', 'posted', '900'])
  })

  test('T-FUL-118 a refusal another try cannot cure fails at once, and a refused key stops the account', async ({
    assert,
  }) => {
    const { courier } = held
    const world = await parcelWithCourier()
    await waitingComment(world, 'Hello')
    courier.script.posts = [{ outcome: 'refused', error: REFUSED }]
    assert.equal(await sync(world), 'failed')
    const [row] = await commentRows(world)
    assert.equal(row.posting_state, 'failed')
    assert.isNull(row.post_attempted_at)
    const account = await db.from('logistics_accounts').where('id', world.accountId).firstOrFail()
    assert.equal(account.status, 'invalid')

    const other = await parcelWithCourier()
    await waitingComment(other, 'Hello')
    courier.script.commentsRefused = [failure({ code: 'not_found', httpStatus: 404 })]
    assert.equal(await sync(other), 'failed')
    const [unread] = await commentRows(other)
    assert.equal(unread.posting_state, 'failed')
    // Nor does the poll ask for that list again on every run.
    const asked = await db.from('shipments').where('id', other.shipmentId).firstOrFail()
    assert.isNotNull(asked.comments_read_at)
    // Words the courier does not take say nothing about the next ones.
    const third = await parcelWithCourier()
    await waitingComment(third, 'Odd words', 20)
    await waitingComment(third, 'Fine words', 10)
    courier.script.posts = [
      { outcome: 'refused', error: failure({ code: 'invalid_request', httpStatus: 400 }) },
    ]
    assert.equal(await sync(third), 'in_step')
    const rows = await rowsOf(third)
    assert.deepEqual(
      rows.map((one) => one[2]),
      ['failed', 'posted']
    )
  })

  test('T-FUL-118 a list that cannot be read posts nothing', async ({ assert }) => {
    const { courier } = held
    const world = await parcelWithCourier()
    await waitingComment(world, 'Hello')
    courier.script.commentsRefused = [failure()]
    assert.isTrue(await asksAgain(sync(world)))
    assert.deepEqual(
      courier.calls.map((call) => call.method),
      ['listComments']
    )
    assert.deepEqual(await rowsOf(world), [['Hello', 'shop', 'pending', null]])
  })

  test('T-FUL-118 more than one run’s worth goes on in the next', async ({ assert }) => {
    const { courier } = held
    const world = await parcelWithCourier()
    for (let i = 0; i <= POSTS_PER_RUN; i++) await waitingComment(world, `Number ${i}`, 60 - i)
    await sync(world)
    const posted = () => courier.calls.filter((call) => call.method === 'postComment').length
    assert.equal(posted(), POSTS_PER_RUN)
    assert.equal(await jobsOf(world), 1)
    await sync(world)
    assert.equal(posted(), POSTS_PER_RUN + 1)
  })

  test('T-FUL-118 a parcel that is not the courier’s, or not this shop’s, is left alone', async ({
    assert,
  }) => {
    const { courier } = held
    const world = await parcelWithCourier()
    const other = await parcelWithCourier()
    assert.equal(await sync({ ...world, shopId: other.shopId }), 'not_booked')
    await db
      .from('shipments')
      .where('id', world.shipmentId)
      .update({ status: 'cancelled', cancelled_at: db.raw('now()') })
    // Its comments are still read: the courier may answer about a parcel it was told to cancel.
    assert.equal(await sync(world), 'in_step')
    assert.lengthOf(courier.calls, 1)
  })

  test('T-FUL-118 the poll sends the job for news, for a list unread for long and for a lost job', async ({
    assert,
  }) => {
    const { courier } = held
    const news = await parcelWithCourier()
    const known = await parcelWithCourier()
    const unread = await parcelWithCourier()
    const lost = await parcelWithCourier()
    courier.script.comments.set(known.externalId, [inCourierList('701', 'Known')])
    for (const world of [news, known, lost]) await sync(world)
    await waitingComment(lost, 'Its job was lost', 180)
    await waitingComment(known, 'Its job is on its way', 30)
    courier.script.news = [
      { externalId: '700', externalShipmentId: news.externalId },
      { externalId: '701', externalShipmentId: known.externalId },
      { externalId: '702', externalShipmentId: '1' },
    ]
    await pollCourierComments(null)
    assert.equal(await jobsOf(news), 1, 'news')
    assert.equal(await jobsOf(known), 0, 'known')
    assert.equal(await jobsOf(unread), 1, 'unread')
    assert.equal(await jobsOf(lost), 1, 'lost')
  })

  test('T-FUL-118 one account the courier refuses does not keep the others from being read', async ({
    assert,
  }) => {
    const { courier } = held
    const refusedOne = await parcelWithCourier()
    const fine = await parcelWithCourier()
    for (const world of [refusedOne, fine]) await sync(world)
    courier.script.newsErrors.set(refusedOne.accountId, failure())
    courier.script.news = [{ externalId: '800', externalShipmentId: fine.externalId }]
    const lines = await captureLogs(async () => {
      await pollCourierComments(null)
    })
    assert.equal(await jobsOf(fine), 1)
    assert.equal(await jobsOf(refusedOne), 0)
    const [line] = lines.filter((one) => one.fields.event === 'courier.comments_unread')
    assert.include(line.fields, { account_id: refusedOne.accountId, code: 'timeout' })
  })

  test('T-FUL-118 a callback sends the job once, and stores and logs nothing of its body', async ({
    assert,
  }) => {
    const world = await parcelWithCourier()
    const token = courierCallbackToken(world.accountId)!
    const call = (orderId: string) =>
      fetch(
        `${serverUrl()}/api/v1/webhooks/couriers/ncm/${world.accountId}?token=${encodeURIComponent(token)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            event: 'comment_added',
            order_id: orderId,
            comment: 'words from a callback',
          }),
        }
      )
    const lines = await captureLogs(async () => {
      assert.equal(await statusOf(call(world.externalId)), 200)
      assert.equal(await statusOf(call(world.externalId)), 200)
      assert.equal(await statusOf(call('1')), 200)
    })
    assert.equal(await jobsOf(world), 1)
    assert.lengthOf(await commentRows(world), 0)
    assert.notInclude(JSON.stringify(lines), 'words from a callback')
  })
})
