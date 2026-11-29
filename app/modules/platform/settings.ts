import db from '@adonisjs/lucid/services/db'
import type { QueryClientContract } from '@adonisjs/lucid/types/database'

/*
 * Reads one `platform_settings` value inside the caller's transaction, as
 * values that move deadlines must be read where they are used and copied onto
 * the row (docs/04a §15.1). Returns `fallback` for a key that is not seeded.
 * A page's read passes a plain client (`db.connection()`).
 */
export async function settingIn<T>(trx: QueryClientContract, key: string, fallback: T): Promise<T> {
  const row = await trx.from('platform_settings').where('key', key).select('value').first()
  return row ? (row.value as T) : fallback
}

/*
 * The kill switch as pages show it (docs/04a §15.1 `checkout_enabled` and
 * `maintenance_banner`; 01 FR-ADM-010, AC-FR-ADM-010-1; 02 AC-J00-11; 08
 * §2.7 "Kill-switch banner"; R1-S part 4b). Not a value that moves money or a
 * deadline, so the 60-second cache of 04a §15.1 applies: each web process
 * keeps the last read for `CHECKOUT_STATUS_TTL_MS` (30 seconds), so a change
 * shows on every page within 60 seconds even when the change reaches the
 * process just after a read, and a page render costs no query in between.
 * The operations that stop checkout (parts 4e and 4f) read the setting in
 * their own transaction (`settingIn`), never this cache.
 *
 * `enabled` is false only when the setting is exactly `false`; a missing or
 * malformed value is "enabled", the seeded default. `banner` is the text, or
 * "" when there is none. A failed read is not cached and is thrown, so the
 * next call asks again; the caller decides what a page shows meanwhile
 * (`app/middleware/inertia_middleware.ts` shows no banner). A read made while
 * a refresh is running joins it, so a busy process asks once per expiry.
 */
export type CheckoutStatus = { enabled: boolean; banner: string }

export const CHECKOUT_STATUS_TTL_MS = 30_000

let cached: { status: CheckoutStatus; readAt: number } | null = null
let refreshing: Promise<CheckoutStatus> | null = null
// Counts resets, so a read that was running when one happened does not fill the cache.
let epoch = 0

async function readCheckoutStatus(): Promise<CheckoutStatus> {
  const rows: { key: string; value: unknown }[] = await db
    .connection()
    .from('platform_settings')
    .whereIn('key', ['checkout_enabled', 'maintenance_banner'])
    .select('key', 'value')
  const value = (key: string) => rows.find((row) => row.key === key)?.value
  const banner = value('maintenance_banner')
  return {
    enabled: value('checkout_enabled') !== false,
    banner: typeof banner === 'string' ? banner.trim() : '',
  }
}

export async function checkoutStatus(): Promise<CheckoutStatus> {
  if (cached && Date.now() - cached.readAt < CHECKOUT_STATUS_TTL_MS) return cached.status
  if (refreshing) return refreshing
  const started = epoch
  const read: Promise<CheckoutStatus> = readCheckoutStatus()
    .then((status) => {
      if (epoch === started) cached = { status, readAt: Date.now() }
      return status
    })
    .finally(() => {
      if (refreshing === read) refreshing = null
    })
  refreshing = read
  return read
}

// Forgets the cached read. Tests call it after they change either setting, and after they roll back.
export function resetCheckoutStatusCache() {
  epoch += 1
  cached = null
  refreshing = null
}
