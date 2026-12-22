import app from '@adonisjs/core/services/app'
import logger from '@adonisjs/core/services/logger'
import db from '@adonisjs/lucid/services/db'
import type { ChainableContract } from '@adonisjs/lucid/types/querybuilder'
import { chatPhotoKeys, finalKey } from '#modules/media/domain/media_keys'
import { CLEANUP_MARGIN_HOURS } from '#modules/media/domain/media_limits'
import type { MediaStatus } from '#modules/media/domain/media_status'
import type { CallContext } from '#modules/platform/ports/call_context'
import { ObjectStorage } from '#modules/platform/ports/object_storage'
import { jobTx } from '#modules/platform/tx'

/*
 * The clean-up of media (docs/03 §9, ADR-0013 decision 6, 04a §7.13): which
 * assets lose their objects, and how. `media.cleanup_abandoned` runs both
 * rules every night, and `deleteReleasedPhotos` the second one for a few
 * photos at once.
 *
 * For each asset, oldest first, the objects are deleted outside any
 * transaction, then a compare-and-set marks it `deleted`, the row kept as a
 * tombstone: it must still have the status it was read with, and the rule must
 * still take it, so an asset that moved on meanwhile is left alone. The mark also
 * clears what the rule `forgets`. Deleting
 * twice is harmless. An asset whose delete fails is skipped and the others go
 * on, so one bad object cannot stop the rest; the caller throws
 * `tally.lastError` at the end.
 */
type CleanupRow = { id: string; shop_id: string; status: MediaStatus; original_key: string }

export type CleanupRule = {
  // Narrows a query of `media_assets` to the assets the rule takes now.
  due: (query: ChainableContract) => void
  // The column that says which is the oldest.
  oldestBy: 'created_at' | 'delete_after'
  // Every object of the private bucket that the asset may have.
  keys: (row: CleanupRow) => string[]
  // The columns that the tombstone does not keep.
  forgets: readonly ('uploaded_by' | 'upload_etag' | 'sha256')[]
}

/*
 * An upload never finished (`pending_upload`) or `rejected`, created more than
 * 24 hours ago. A `rejected` asset's final key goes too, since an attempt that
 * later failed may have written it. Only a `rejected` asset's, which is final:
 * a `pending_upload` one has had no worker run, and may be finished and
 * processed while this run goes, its final key then live. Never a chat photo:
 * a sent one may be as old as its chat, and the rule below is its only one.
 */
export const ABANDONED_UPLOADS: CleanupRule = {
  due: (query) =>
    query
      .whereIn('status', ['pending_upload', 'rejected'])
      .whereRaw(`kind <> 'chat_image'`)
      .whereRaw(`created_at < now() - interval '24 hours'`),
  oldestBy: 'created_at',
  keys: (row) =>
    row.status === 'rejected'
      ? [row.original_key, finalKey(row.shop_id, row.id)]
      : [row.original_key],
  forgets: [],
}

/*
 * A chat photo whose `delete_after` passed at least `CLEANUP_MARGIN_HOURS` ago,
 * in any status (docs/04a §7.13 "Chat photos"; chat part C5): the uploaded file
 * and both copies go. A send takes a photo only while `delete_after` is in the
 * future (`keepChatPhotos`) and nothing moves a time that has passed back into
 * the future, so no message can come to hold a photo that this rule takes, not
 * even one that the worker finishes meanwhile: its status is then another, the
 * compare-and-set misses, and the next run takes it. When the mark comes first,
 * the worker deletes what it wrote (`jobs/process_upload.ts`).
 *
 * The tombstone of a chat photo names nobody: who uploaded it goes, and so do the
 * hash and the ETag, by which a picture that somebody has could be matched to it.
 *
 * `now()` is the start of this query's own transaction, so it is never later
 * than the clock, and unlike `clock_timestamp()` it can use the index
 * `media_assets_delete_after_idx`.
 */
export const PHOTOS_PAST_THEIR_TIME: CleanupRule = {
  due: (query) =>
    query
      .where('kind', 'chat_image')
      .whereRaw(`status <> 'deleted'`)
      .whereRaw('delete_after <= now() - make_interval(hours => ?::int)', [CLEANUP_MARGIN_HOURS]),
  oldestBy: 'delete_after',
  keys: (row) => chatPhotoKeys(row.shop_id, row.id),
  forgets: ['uploaded_by', 'upload_etag', 'sha256'],
}

const CLEANUP_BATCH = 100

export type CleanupTally = { deleted: number; failed: number; lastError: unknown }
export const newTally = (): CleanupTally => ({ deleted: 0, failed: 0, lastError: null })

// Cleans what `rule` takes, only those of `ids` when given, until `tally.deleted` reaches `limit`.
export async function cleanUp(
  rule: CleanupRule,
  tally: CleanupTally,
  options: { limit: number; requestId: string | null; ids?: readonly string[] }
): Promise<void> {
  const storage = await app.container.make(ObjectStorage)
  const ctx: CallContext = { requestId: options.requestId, timeoutMs: 10_000 }
  const marks = Object.fromEntries(rule.forgets.map((column) => [column, null]))
  const seen = new Set<string>()
  while (tally.deleted < options.limit) {
    const query = db.from('media_assets')
    rule.due(query)
    if (options.ids) query.whereIn('id', [...options.ids])
    const rows: CleanupRow[] = await query
      .whereNotIn('id', [...seen])
      .orderBy(rule.oldestBy)
      .limit(Math.min(CLEANUP_BATCH, options.limit - tally.deleted))
      .select('id', 'shop_id', 'status', 'original_key')
    if (rows.length === 0) return
    for (const row of rows) {
      seen.add(row.id)
      try {
        for (const key of rule.keys(row)) await storage.delete('private', key, ctx)
      } catch (error) {
        tally.failed += 1
        tally.lastError = error
        logger.warn(
          { media_asset_id: row.id, error: (error as Error).name },
          'media.cleanup_object_not_deleted'
        )
        continue
      }
      const marked = await jobTx((trx) => {
        const asset = trx.from('media_assets').where({ id: row.id, status: row.status })
        rule.due(asset)
        return asset.update({ status: 'deleted', ...marks }).returning('id')
      })
      tally.deleted += marked.length
    }
  }
}

// How many assets `rule` still takes.
export async function leftBy(rule: CleanupRule): Promise<number> {
  const query = db.from('media_assets')
  rule.due(query)
  const left = await query.count('* as count').first()
  return Number(left?.count ?? 0)
}
