import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { sendJob } from '#modules/platform/jobs'
import {
  courierReadsComments,
  forCourier,
  isCourierCommand,
  type CourierBoundComment,
  type CourierComment,
} from '#modules/logistics/actions/courier_calls'
import type {
  OrderCommentAudience,
  OrderCommentAuthor,
  OrderCommentKind,
  OrderCommentPostingState,
} from '#shared/orders/order_comment'

/*
 * The comments on a shop order (docs/04a §11.10; docs/05 §6.3 "Comments"; vendor workspace part
 * V4b): the seller's list of them, and what the job that keeps them in step with the courier
 * reads and writes. A comment for the team is only ever read by `shopOrderComments`; everything
 * that has to do with the courier says `audience = 'courier'` in its query.
 */

export type ShopOrderComment = {
  id: string
  audience: OrderCommentAudience
  kind: OrderCommentKind
  authorType: OrderCommentAuthor
  authorUserId: string | null
  // The courier whose staff could read it, of the parcel it was written on; null for the team's.
  courierName: string | null
  body: string | null
  posting: OrderCommentPostingState | null
  writtenAt: Date
}

// The shop order a comment list is of, with what decides who may read the words (docs/07 §5.2).
export type CommentedShopOrder = {
  id: string
  status: string
  completedAt: Date | null
  cancelledAt: Date | null
  rejectedAt: Date | null
  // The courier whose staff read a comment written now, or null while no parcel is with one.
  sharedWith: string | null
}

/*
 * The parcel whose courier a comment can go to: the live one, once the courier has it on its
 * books (`external_shipment_id`), of an account that still works with a courier whose staff read
 * comments. The same rule decides what the composer offers and what `addShopOrderComment` takes.
 */
export async function commentableParcel(
  shopOrderId: string,
  client: TransactionClientContract | typeof db = db
) {
  const row = await client
    .from('shipments as s')
    .join('logistics_accounts as la', 'la.id', 's.logistics_account_id')
    .join('logistics_providers as lp', 'lp.code', 'la.provider_code')
    .where('s.shop_order_id', shopOrderId)
    .whereNot('s.status', 'cancelled')
    .whereNotNull('s.external_shipment_id')
    .where('la.status', 'active')
    .select('s.id', 'la.provider_code', 'lp.name')
    .first()
  if (!row || !courierReadsComments(row.provider_code)) return null
  return {
    shipmentId: row.id as string,
    providerCode: row.provider_code as string,
    courierName: row.name as string,
  }
}

export async function commentedShopOrder(
  shopId: string,
  number: string
): Promise<CommentedShopOrder | null> {
  const row = await db
    .from('shop_orders')
    .where({ shop_id: shopId, number })
    .whereNotNull('acceptance_due_at')
    .select('id', 'status', 'completed_at', 'cancelled_at', 'rejected_at')
    .first()
  if (!row) return null
  const parcel = await commentableParcel(row.id)
  return {
    id: row.id,
    status: row.status,
    completedAt: row.completed_at,
    cancelledAt: row.cancelled_at,
    rejectedAt: row.rejected_at,
    sharedWith: parcel?.courierName ?? null,
  }
}

const SORT_KEY_COLUMN_SQL = `to_char(c.written_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS sort_key`

/*
 * "Cancel booking" asks the courier by posting the one word its staff act on (docs/05 §6.3), which
 * then stands in its list like any comment of the shop's. A member's own comment never holds that
 * word alone, so what does is a request to cancel, made here or in the courier's portal.
 */
function kindOf(row: {
  audience: OrderCommentAudience
  author_type: string
  provider_code: string | null
  body: string | null
}): OrderCommentKind {
  const asks =
    row.audience === 'courier' &&
    row.author_type === 'shop' &&
    row.provider_code !== null &&
    row.body !== null &&
    isCourierCommand(row.provider_code, row.body)
  return asks ? 'cancellation_request' : 'comment'
}

// One page of an order's comments, newest first, for a shop order the caller found in its shop.
export async function shopOrderComments(
  shopOrderId: string,
  options: {
    audience?: OrderCommentAudience
    limit: number
    seek: { key: string; id: string } | null
  }
) {
  const query = db
    .from('shop_order_comments as c')
    .leftJoin('shipments as s', 's.id', 'c.shipment_id')
    .leftJoin('logistics_accounts as la', 'la.id', 's.logistics_account_id')
    .leftJoin('logistics_providers as lp', 'lp.code', 'la.provider_code')
    .where('c.shop_order_id', shopOrderId)
    .orderBy([
      { column: 'c.written_at', order: 'desc' },
      { column: 'c.id', order: 'desc' },
    ])
    .limit(options.limit + 1)
    .select(
      'c.id',
      'c.audience',
      'c.author_type',
      'c.author_user_id',
      'c.body',
      'c.posting_state',
      'c.written_at',
      'la.provider_code',
      'lp.name as courier_name',
      db.raw(SORT_KEY_COLUMN_SQL)
    )
  if (options.audience) query.where('c.audience', options.audience)
  if (options.seek) {
    query.whereRaw('(c.written_at, c.id) < (?::timestamptz, ?::uuid)', [
      options.seek.key,
      options.seek.id,
    ])
  }
  const found = await query
  const rows = found.slice(0, options.limit)
  const last = found.length > options.limit ? rows.at(-1) : undefined
  return {
    items: rows.map(
      (row): ShopOrderComment => ({
        id: row.id,
        audience: row.audience,
        kind: kindOf(row),
        authorType: row.author_type,
        authorUserId: row.author_user_id,
        courierName: row.audience === 'courier' ? row.courier_name : null,
        body: row.body,
        posting: row.posting_state,
        writtenAt: row.written_at,
      })
    ),
    last: last ? { key: last.sort_key as string, id: last.id as string } : null,
  }
}

/*
 * Sends the job that brings a parcel's comments in step with the courier. The queue is `stately`
 * and the key is the parcel (docs/03 §9): while one waits, another send is refused, which is
 * expected, since the waiting one reads everything when it runs.
 */
export function sendCommentSync(
  trx: TransactionClientContract,
  shipmentId: string,
  shopId: string,
  requestId: string | null
) {
  return sendJob(
    trx,
    'orders.sync_courier_comments',
    { shipment_id: shipmentId, shop_id: shopId, request_id: requestId, causation_id: null },
    { singletonKey: shipmentId }
  )
}

// How long after it was written a comment may still be posted: later it would only mislead.
export const POST_WINDOW_SECONDS = 3600
// How far the courier's clock and ours may differ when its copy of a comment is looked for.
const CLOCK_SKEW_MS = 2 * 60_000

// Which of two comments with the same words the courier's copy is: the one it most likely took.
const LIKELIEST: Record<OrderCommentPostingState, number> = {
  posted: 0,
  pending: 1,
  unknown: 2,
  failed: 3,
}

// The words without what a form or a portal may change: runs of spaces and line breaks.
const sameWords = (a: string, b: string) => plain(a) === plain(b)
const plain = (words: string) => words.normalize('NFC').replaceAll(/\s+/gu, ' ').trim()

/*
 * Stores what is new in the courier's list of a parcel's comments. The shop's own come back in
 * it: each is matched, once, to the comment written here with the same words, which is `posted`
 * from then on whatever was thought of it, so a post that ended without an answer is settled by
 * the next read. What matches nothing was written in the courier's portal, or by its staff.
 */
export async function storeCourierComments(
  trx: TransactionClientContract,
  parcel: { shipmentId: string; shopId: string; shopOrderId: string },
  comments: readonly CourierComment[]
) {
  const kept: {
    id: string
    external_id: string | null
    posting_state: OrderCommentPostingState | null
    body: string | null
    written_at: Date
  }[] = await trx
    .from('shop_order_comments')
    .where({ shipment_id: parcel.shipmentId, audience: 'courier' })
    .orderBy([{ column: 'written_at' }, { column: 'id' }])
    .select('id', 'external_id', 'posting_state', 'body', 'written_at')
  const known = new Set(kept.map((row) => row.external_id))
  const unmatched = kept
    .filter((row) => row.posting_state !== null && row.external_id === null)
    .sort((a, b) => LIKELIEST[a.posting_state!] - LIKELIEST[b.posting_state!])
  let added = 0
  for (const comment of comments) {
    // Stored before, or twice in this list.
    if (known.has(comment.externalId)) continue
    const mine = comment.byShop
      ? unmatched.findIndex(
          (row) =>
            row.body !== null &&
            sameWords(row.body, comment.body) &&
            comment.writtenAt.getTime() >= row.written_at.getTime() - CLOCK_SKEW_MS
        )
      : -1
    if (mine !== -1) {
      const [row] = unmatched.splice(mine, 1)
      await trx
        .from('shop_order_comments')
        .where('id', row.id)
        .update({
          external_id: comment.externalId,
          posting_state: 'posted',
          post_attempted_at: trx.raw('coalesce(post_attempted_at, now())'),
        })
      known.add(comment.externalId)
      continue
    }
    const inserted = await trx.rawQuery<{ rows: { id: string }[] }>(
      `INSERT INTO shop_order_comments
         (shop_id, shop_order_id, shipment_id, audience, author_type, body, external_id, written_at)
       VALUES (?, ?, ?, 'courier', ?, ?, ?, ?)
       ON CONFLICT (shipment_id, external_id) WHERE external_id IS NOT NULL DO NOTHING
       RETURNING id`,
      [
        parcel.shopId,
        parcel.shopOrderId,
        parcel.shipmentId,
        comment.byShop ? 'shop' : 'courier',
        comment.body,
        comment.externalId,
        comment.writtenAt,
      ]
    )
    known.add(comment.externalId)
    added += inserted.rows.length
  }
  return added
}

/*
 * The comments of a parcel that still wait to be posted are given up once `POST_WINDOW_SECONDS`
 * have passed: `unknown` when one of the tries may have reached the courier, else `failed`. A window
 * of null gives up all of them, whatever their age: the courier refused for good.
 */
export async function giveUpOldComments(
  trx: TransactionClientContract,
  shipmentId: string,
  windowSeconds: number | null = POST_WINDOW_SECONDS
) {
  const waiting = trx
    .from('shop_order_comments')
    .where({ shipment_id: shipmentId, audience: 'courier', posting_state: 'pending' })
  if (windowSeconds !== null) {
    waiting.whereRaw('written_at <= clock_timestamp() - make_interval(secs => ?)', [windowSeconds])
  }
  const given = await waiting
    .update({
      posting_state: trx.raw(
        `CASE WHEN post_attempted_at IS NULL THEN 'failed' ELSE 'unknown' END`
      ),
    })
    .returning('id')
  return given.length
}

export type WaitingComment = {
  id: string
  words: CourierBoundComment
  // When an earlier try may have arrived; null when none may.
  triedAt: Date | null
  // That try is so recent that the courier's list may not show it yet.
  settling: boolean
}

const SETTLING_COLUMN_SQL = `coalesce(post_attempted_at > clock_timestamp() - make_interval(secs => ?), false) AS settling`

// What still waits to be posted on a parcel, oldest first; never a comment for the team.
export async function commentsToPost(
  trx: TransactionClientContract,
  shipmentId: string,
  limit: number,
  settleSeconds: number
): Promise<WaitingComment[]> {
  const rows = await trx
    .from('shop_order_comments')
    .where({ shipment_id: shipmentId, audience: 'courier', posting_state: 'pending' })
    .whereNotNull('body')
    .orderBy([{ column: 'written_at' }, { column: 'id' }])
    .limit(limit)
    .select(
      'id',
      'audience',
      'body',
      'post_attempted_at',
      trx.raw(SETTLING_COLUMN_SQL, [settleSeconds])
    )
  return rows.map((row) => ({
    id: row.id,
    words: forCourier({ audience: row.audience, body: row.body }),
    triedAt: row.post_attempted_at,
    settling: row.settling,
  }))
}
