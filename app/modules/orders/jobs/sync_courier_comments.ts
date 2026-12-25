import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { raiseAlert } from '#modules/platform/alerts'
import type { JobPayloads } from '#modules/platform/jobs'
import { jobTx } from '#modules/platform/tx'
import {
  courierReadsComments,
  postCourierComment,
  readCourierComments,
  readNewestCourierComments,
} from '#modules/logistics/actions/courier_calls'
import { markAccountInvalid } from '#modules/logistics/actions/courier_accounts'
import { MOVING_COURIER_STATUSES } from '#modules/orders/domain/shipment_machine'
import {
  commentsToPost,
  giveUpOldComments,
  POST_WINDOW_SECONDS,
  sendCommentSync,
  storeCourierComments,
} from '#modules/orders/internal/order_comments'

/*
 * The comments between a shop and its courier (docs/05 §6.3 "Comments", docs/04a §11.10; vendor
 * workspace part V4b).
 *
 * `orders.sync_courier_comments`, one parcel: reads the courier's list, stores what is new, and
 * then posts what waits, oldest first. A post is not idempotent and gives no ID back, so nothing
 * is posted before the list was read in the same run, and a post that ended without a clear answer
 * ends the run: the retry finds it in the list, or posts it again. Another job of the parcel that
 * starts before the courier's list can show it posts nothing (`POST_SETTLE_SECONDS`). Two runs
 * never overlap: the queue is `stately`, keyed by the parcel, and a run's calls end before the job
 * expires. What waits on a cancelled parcel is given up, though its list is still read. A
 * comment is given up an hour after it was written (`giveUpOldComments`), or at once when the
 * courier refuses for a reason that another try cannot cure; the shop reads which on the order's
 * page and may write it again.
 *
 * `orders.poll_courier_comments`, every 10 minutes, sends that job for what no callback told of:
 * a parcel named by one of the account's newest comments that is not stored yet, a moving parcel
 * whose list was not read for 12 hours, and a comment still waiting after 2 minutes, whose job was
 * lost. It costs one read per account with parcels.
 *
 * No comment is ever logged, and a failure of the courier raises no alert of its own: the status
 * poll of the same account does (`courier.poll_failed`), and marks an account whose key is refused.
 */

export class RetryableCommentSync extends Error {
  constructor(code: string) {
    super(`the courier's comments could not be brought in step (${code}); retrying`)
    this.name = 'RetryableCommentSync'
  }
}

// At most this many posts a run, 10 s each at worst, with the read inside the job's 120 s.
export const POSTS_PER_RUN = 5
// How long after a try without a clear answer the comment is not posted again: the courier's list
// may not show it yet. Under the queue's shortest retry, 60 s after the try has ended.
export const POST_SETTLE_SECONDS = 50
// How long a waiting comment may stand before the poll sends its job again.
export const LOST_COMMENT_JOB_SECONDS = 120
// How long a moving parcel's list may go unread.
export const COMMENTS_UNREAD_SECONDS = 12 * 3600

// Refusals another try cannot cure (as `request_courier_cancellation.ts`).
const PERMANENT = new Set([
  'auth_failed',
  'not_configured',
  'credentials_unavailable',
  'not_found',
  'invalid_request',
])

type Refusal = { code: string; httpStatus: number | null }

export async function syncCourierCommentsJob(
  payload: JobPayloads['orders.sync_courier_comments'],
  job: { requestId: string | null },
  { windowSeconds = POST_WINDOW_SECONDS, settleSeconds = POST_SETTLE_SECONDS } = {}
) {
  // The lock waits for a comment that is being written now, whose own job this one stands for.
  const parcel = await jobTx(async (trx) => {
    const row = await trx
      .from('shipments')
      .where({ id: payload.shipment_id, shop_id: payload.shop_id })
      .forUpdate()
      .first()
    if (!row?.external_shipment_id) return null
    const account = await trx
      .from('logistics_accounts')
      .where('id', row.logistics_account_id)
      .select('provider_code')
      .firstOrFail()
    if (!courierReadsComments(account.provider_code)) return null
    return {
      shipmentId: row.id as string,
      shopId: row.shop_id as string,
      shopOrderId: row.shop_order_id as string,
      accountId: row.logistics_account_id as string,
      externalShipmentId: row.external_shipment_id as string,
    }
  })
  if (!parcel) return 'not_booked'

  const refused = (error: Refusal) =>
    jobTx(async (trx) => {
      await markRefusedAccount(trx, parcel.accountId, error)
      // For good: nothing that waits is sent any more. Else only what has waited too long.
      await giveUpOldComments(
        trx,
        parcel.shipmentId,
        PERMANENT.has(error.code) ? null : windowSeconds
      )
    })

  const list = await readCourierComments(parcel.accountId, parcel.externalShipmentId)
  if (!list.ok) {
    await refused(list.error)
    if (!PERMANENT.has(list.error.code)) throw new RetryableCommentSync(list.error.code)
    // Read, as far as it can be: the poll asks again in 12 hours, not on its next run.
    await jobTx((trx) => markRead(trx, parcel.shipmentId))
    return 'failed'
  }

  const waiting = await jobTx(async (trx) => {
    // This locks the parcel, so what it says of a cancellation holds for the rest.
    const status = await markRead(trx, parcel.shipmentId)
    await storeCourierComments(trx, parcel, list.value)
    await giveUpOldComments(trx, parcel.shipmentId, status === 'cancelled' ? null : windowSeconds)
    return commentsToPost(trx, parcel.shipmentId, POSTS_PER_RUN + 1, settleSeconds)
  })

  for (const comment of waiting.slice(0, POSTS_PER_RUN)) {
    // Its own job tries again, or the poll does; the ones after it wait, to arrive in order.
    if (comment.settling) return 'waits_for_an_answer'
    // Before the call: a worker that dies in it leaves a comment that may have arrived.
    const attempted = await jobTx((trx) =>
      trx
        .from('shop_order_comments')
        .where({ id: comment.id, audience: 'courier', posting_state: 'pending' })
        .update({ post_attempted_at: trx.raw('now()') })
        .returning('id')
    )
    if (attempted.length === 0) continue
    const outcome = await postCourierComment(
      parcel.accountId,
      parcel.externalShipmentId,
      comment.words
    )
    if (outcome.outcome === 'succeeded') {
      await jobTx((trx) => settle(trx, comment.id, { posting_state: 'posted' }))
      continue
    }
    if (outcome.outcome === 'refused' && outcome.error.code === 'invalid_request') {
      // These words are not taken; the next comment's may be.
      await jobTx((trx) =>
        settle(trx, comment.id, {
          posting_state: comment.triedAt === null ? 'failed' : 'unknown',
          post_attempted_at: comment.triedAt,
        })
      )
      continue
    }
    if (outcome.outcome === 'refused') {
      // It did not arrive, so this try counts for nothing when the comment is given up; an earlier
      // one that may have arrived still does.
      await jobTx((trx) => settle(trx, comment.id, { post_attempted_at: comment.triedAt }))
      await refused(outcome.error)
      if (PERMANENT.has(outcome.error.code)) return 'failed'
    }
    throw new RetryableCommentSync(outcome.error.code)
  }

  if (waiting.length > POSTS_PER_RUN) {
    await jobTx((trx) => sendCommentSync(trx, parcel.shipmentId, parcel.shopId, job.requestId))
  }
  return 'in_step'
}

const settle = (trx: TransactionClientContract, id: string, values: Record<string, unknown>) =>
  trx.from('shop_order_comments').where({ id, posting_state: 'pending' }).update(values)

// Answers the parcel's status.
async function markRead(trx: TransactionClientContract, shipmentId: string) {
  const [row] = await trx
    .from('shipments')
    .where('id', shipmentId)
    .update({ comments_read_at: trx.raw('now()') })
    .returning('status')
  return row.status as string
}

// Only a 401 says the token is bad; a 403 may be about this one parcel.
async function markRefusedAccount(
  trx: TransactionClientContract,
  accountId: string,
  error: Refusal
) {
  if (error.httpStatus !== 401) return
  if ((await markAccountInvalid(trx, accountId)) === 'marked') {
    raiseAlert('courier.poll_failed', { account_id: accountId, code: error.code }, trx)
  }
}

type ParcelRow = { id: string; shop_id: string }

// The ages are parameters for tests, whose transaction holds now() still; the job uses the defaults.
export async function pollCourierComments(
  requestId: string | null,
  lostSeconds = LOST_COMMENT_JOB_SECONDS,
  unreadSeconds = COMMENTS_UNREAD_SECONDS
) {
  const parcels = new Map<string, string>()
  const add = (rows: readonly ParcelRow[]) => {
    for (const row of rows) parcels.set(row.id, row.shop_id)
  }

  const accounts: { id: string; provider_code: string }[] = await db
    .from('logistics_accounts as la')
    .where('la.status', 'active')
    .whereExists((q) =>
      q
        .from('shipments as s')
        .whereRaw('s.logistics_account_id = la.id')
        .whereIn('s.status', [...MOVING_COURIER_STATUSES])
    )
    .orderBy('la.id')
    .select('la.id', 'la.provider_code')
  const read = accounts.filter((account) => courierReadsComments(account.provider_code))
  for (const account of read) {
    const news = await readNewestCourierComments(account.id)
    if (!news.ok) {
      logger.warn(
        { event: 'courier.comments_unread', account_id: account.id, code: news.error.code },
        'the newest comments of a courier account could not be read'
      )
      continue
    }
    add(await parcelsWithNews(account.id, news.value))
  }

  if (read.length > 0) {
    add(
      await db
        .from('shipments')
        .whereIn(
          'logistics_account_id',
          read.map((account) => account.id)
        )
        .whereIn('status', [...MOVING_COURIER_STATUSES])
        .whereNotNull('external_shipment_id')
        .whereRaw(
          `(comments_read_at IS NULL OR comments_read_at < now() - make_interval(secs => ?))`,
          [unreadSeconds]
        )
        .select('id', 'shop_id')
    )
  }
  add(
    await db
      .from('shop_order_comments')
      .where({ audience: 'courier', posting_state: 'pending' })
      .where(
        'written_at',
        '<',
        db.raw('clock_timestamp() - make_interval(secs => ?)', [lostSeconds])
      )
      .distinct('shipment_id as id', 'shop_id')
  )

  await jobTx(async (trx) => {
    for (const [shipmentId, shopId] of parcels) {
      await sendCommentSync(trx, shipmentId, shopId, requestId)
    }
  })
  return { accounts: read.length, sent: parcels.size }
}

// The account's parcels that the newest comments name and whose comment is not stored yet.
async function parcelsWithNews(
  accountId: string,
  news: readonly { externalId: string; externalShipmentId: string }[]
): Promise<ParcelRow[]> {
  if (news.length === 0) return []
  const { rows } = await db.rawQuery(
    `SELECT DISTINCT s.id, s.shop_id
     FROM unnest(?::text[], ?::text[]) AS n (parcel, comment)
     JOIN shipments s ON s.logistics_account_id = ? AND s.external_shipment_id = n.parcel
     WHERE NOT EXISTS (SELECT 1 FROM shop_order_comments c
                       WHERE c.shipment_id = s.id AND c.external_id = n.comment)`,
    [news.map((one) => one.externalShipmentId), news.map((one) => one.externalId), accountId]
  )
  return rows
}
