import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { DomainError } from '#exceptions/domain_error'
import { MIGRATOR_CONNECTION } from '#tests/support/database'
import type { LogLine } from '#tests/support/logs'
import type { OwnerShop } from '#tests/support/shops'

/*
 * Helpers of the concurrency suite, whose tests commit for real (docs/10
 * §3.1): a wait for a request to block on a row lock, so a race does not
 * depend on timing, the race itself, the removal of an owner's shop
 * with its catalog and stock after a test, the removal of the guest
 * sessions that a test's visits made, and the way a race's calls are
 * settled and described.
 */

/*
 * Until `waiters` other backends of this database (one, unless a test says
 * more) wait on a lock in a statement that reads `relation` (at most 10 s),
 * so an unrelated waiter, such as a job worker, does not end the wait early.
 * A test that queues requests on one row sends the next after the count has
 * reached the one before, which fixes the order they are served in.
 * `pg_stat_activity.query` shows only the sessions of the same role (or to a
 * superuser); the server and the tests connect as one role, and were that to
 * change the wait would time out, never pass falsely.
 */
export async function waitForLockWaiter(relation = 'inventory_items', waiters = 1) {
  for (let tries = 0; tries < 100; tries++) {
    const result = await db.rawQuery(
      `SELECT count(*)::int AS waiting FROM pg_stat_activity
        WHERE datname = current_database() AND pid <> pg_backend_pid()
          AND wait_event_type = 'Lock' AND query LIKE ?`,
      [`%${relation}%`]
    )
    if (result.rows[0].waiting >= waiters) return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`${waiters} request(s) never waited on a lock in ${relation}`)
}

/*
 * The race of a request against another writer, whose transaction `trx`
 * already holds its locks: `write` makes the other writer's change, then
 * the request starts, and once it waits on `relation` the writer commits;
 * returns the request's answer. If anything fails first, `trx` rolls back
 * and the request is awaited, so no lock or open request outlives the test
 * and its clean-up cannot block.
 */
export async function commitWhileWaiting<T>(
  trx: TransactionClientContract,
  steps: {
    write: (trx: TransactionClientContract) => Promise<unknown>
    request: () => Promise<T>
    relation?: string
  }
): Promise<T> {
  let pending: Promise<T> | null = null
  try {
    await steps.write(trx)
    pending = steps.request()
    await waitForLockWaiter(steps.relation)
    await trx.commit()
  } catch (error) {
    if (!trx.isCompleted) await trx.rollback()
    await pending?.catch(() => undefined)
    throw error
  }
  return pending
}

/*
 * Deletes the shop of `createOwnerShop`, its products, variants, stock and
 * journal, its media, its audit rows, and the owner with their sessions and
 * idempotency keys, as the migrator with the retention exemption for the
 * append-only rows. The jobs stay: the `catalog.refresh_listing` ones name
 * rows that no longer exist, which the handler treats as nothing to do, and
 * the `media.process_upload` ones name assets that no longer exist, which its handler treats the same way.
 */
export async function purgeOwnerShop(shop: OwnerShop) {
  const trx = await db.connection(MIGRATOR_CONNECTION).transaction()
  const products = () => trx.from('products').where('shop_id', shop.shopId).select('id')
  try {
    await trx.rawQuery(`SET LOCAL dripnepal.retention_purge = 'on'`)
    await trx.from('audit_logs').where('shop_id', shop.shopId).delete()
    await trx.from('inventory_movements').where('shop_id', shop.shopId).delete()
    await trx.from('inventory_items').where('shop_id', shop.shopId).delete()
    await trx.from('variant_option_values').whereIn('product_id', products()).delete()
    await trx.from('product_variants').where('shop_id', shop.shopId).delete()
    await trx.from('product_option_axes').whereIn('product_id', products()).delete()
    await trx.from('product_attribute_values').whereIn('product_id', products()).delete()
    await trx.from('product_media').where('shop_id', shop.shopId).delete()
    await trx.from('products').where('shop_id', shop.shopId).delete()
    await trx.from('media_assets').where('shop_id', shop.shopId).delete()
    await trx.from('shop_memberships').where('shop_id', shop.shopId).delete()
    await trx.from('shop_agreements').where('shop_id', shop.shopId).delete()
    await trx.from('shops').where('id', shop.shopId).delete()
    await trx.from('idempotency_keys').where('actor_scope', shop.ownerId).delete()
    await trx.from('sessions').where('user_id', shop.ownerId).delete()
    await trx.from('users').where('id', shop.ownerId).delete()
    await trx.commit()
  } catch (error) {
    await trx.rollback()
    throw error
  }
}

/*
 * The guest sessions in the table now. A test that makes a guest visit the server takes this
 * first and passes it to `removeSessions` afterwards: a guest session has no user, so nothing
 * else says whose it is.
 */
export async function anonymousSessionIds() {
  const rows = await db
    .connection(MIGRATOR_CONNECTION)
    .from('sessions')
    .whereNull('user_id')
    .select('id')
  return new Set(rows.map((row) => row.id as string))
}

// Deletes, as the migrator, the guest sessions made since `before` was taken; those in `before` stay.
export async function removeSessions(before: ReadonlySet<string>) {
  const made = [...(await anonymousSessionIds())].filter((id) => !before.has(id))
  if (made.length === 0) return
  await db.connection(MIGRATOR_CONNECTION).from('sessions').whereIn('id', made).delete()
}

// What a call answered, or what it threw: a race must end in one or the other.
export type Outcome<T> = { value: T } | { error: unknown }
export const settled = <T>(call: Promise<T>): Promise<Outcome<T>> =>
  call.then(
    (value) => ({ value }),
    (error: unknown) => ({ error })
  )

// The problem code of an outcome that is a `DomainError`, else null.
export const problemOf = (outcome: Outcome<unknown>) =>
  'error' in outcome && outcome.error instanceof DomainError ? outcome.error.problemCode : null

// What a rejected call was, for a failure message: its class and SQLSTATE or problem code, never its text.
export function describe(error: unknown) {
  const reason = error as { constructor?: { name?: string }; code?: unknown; problemCode?: unknown }
  const name = reason?.constructor?.name ?? typeof error
  const code = reason?.problemCode ?? reason?.code
  return typeof code === 'string' ? `${name} ${code}` : name
}

// The lines `withTx` logs when it retries a deadlock: none may exist.
export const deadlocks = (lines: readonly LogLine[]) =>
  lines.filter((line) => line.fields.event === 'db.deadlock_retry')
