import logger from '@adonisjs/core/services/logger'
import db from '@adonisjs/lucid/services/db'
import type { QueryClientContract } from '@adonisjs/lucid/types/database'
import { DomainError } from '#exceptions/domain_error'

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
 * The two COD limits of docs/04a §15.1, read where they are used (they move
 * money, so never a cache) by `quoteCheckout` (R1-S part 4e) and, from part 4f,
 * `placeOrder`, which passes its transaction as `client` so the order is
 * judged by the value it read. The defaults are the seeded ones
 * (`cod_max_order_value_minor` Rs 20,000, `cod_max_open_orders_per_customer`
 * 3 [Assumption A-08; Open OD-18]) and are the value of a key that is not
 * seeded; they live here so the two operations cannot disagree.
 */
export const COD_SETTING_DEFAULTS = {
  cod_max_order_value_minor: 2_000_000,
  cod_max_open_orders_per_customer: 3,
} as const

export type CodLimits = { maxOrderValueMinor: number; maxOpenOrders: number }

/*
 * A whole-number setting as stored. `platform_settings_value_check` keeps any
 * other kind out of the table, so a different one means the check and this
 * code have drifted: the default applies, and the line says which key and what
 * kind of problem (never the value) at `warn`, so it shows.
 */
export function wholeNumberSetting(key: string, value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return value
  logger.warn(
    {
      event: 'platform.setting_malformed',
      key,
      problem: typeof value === 'number' ? 'not_a_whole_number' : 'not_a_number',
    },
    'a setting holds a value of the wrong kind, its default applies'
  )
  return fallback
}

export async function codLimits(client: QueryClientContract = db.connection()): Promise<CodLimits> {
  const orderValueKey = 'cod_max_order_value_minor'
  const openOrdersKey = 'cod_max_open_orders_per_customer'
  const orderValue = await settingIn<unknown>(
    client,
    orderValueKey,
    COD_SETTING_DEFAULTS[orderValueKey]
  )
  const openOrders = await settingIn<unknown>(
    client,
    openOrdersKey,
    COD_SETTING_DEFAULTS[openOrdersKey]
  )
  return {
    maxOrderValueMinor: wholeNumberSetting(
      orderValueKey,
      orderValue,
      COD_SETTING_DEFAULTS[orderValueKey]
    ),
    maxOpenOrders: wholeNumberSetting(
      openOrdersKey,
      openOrders,
      COD_SETTING_DEFAULTS[openOrdersKey]
    ),
  }
}

/*
 * `guest_orders_per_network_hour` (docs/04a §15.1; 00 A-60; R1-S part 4f-ii): the guest orders
 * one client network may place in an hour, 1 to 50 (the setting's CHECK), read where it is used
 * on the plain connection, as the controller of a guest's `placeOrder` builds its limiter. The
 * default is the seeded value and applies when the key is not seeded.
 */
export const GUEST_ORDERS_DEFAULT = 5

export async function guestOrdersPerNetworkHour(
  client: QueryClientContract = db.connection()
): Promise<number> {
  const key = 'guest_orders_per_network_hour'
  return wholeNumberSetting(
    key,
    await settingIn<unknown>(client, key, GUEST_ORDERS_DEFAULT),
    GUEST_ORDERS_DEFAULT
  )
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
 * "" when there is none. A read made while a refresh is running joins it, so
 * a busy process asks once per expiry.
 *
 * A failed read never reaches the caller: a page renders through this, and
 * its cause may be the database. The answer is the last status read
 * successfully, even though it has expired, so a switch that was off stays
 * off through a short outage, or "enabled, no banner" when none was read yet.
 * That answer holds for `CHECKOUT_STATUS_RETRY_MS` (5 seconds) before the
 * next read is tried, so an outage costs one query per window, not one per
 * page. The failure is logged once per window, by the error's class and
 * SQLSTATE code only (a message can quote a value or an address).
 */
export type CheckoutStatus = { enabled: boolean; banner: string }

export const CHECKOUT_STATUS_TTL_MS = 30_000
export const CHECKOUT_STATUS_RETRY_MS = 5_000

const ENABLED: CheckoutStatus = { enabled: true, banner: '' }

// The last status read successfully; kept past its expiry for a failed read to serve.
let cached: { status: CheckoutStatus; readAt: number } | null = null
// When the last read failed, while its retry window is open.
let failedAt: number | null = null
let refreshing: Promise<CheckoutStatus> | null = null
// Counts resets, so a read that was running when one happened does not fill the cache.
let epoch = 0

/*
 * One uncached read of both settings, on `client` (the default connection when it is left out).
 * The page cache below fills from it; the operations that stop checkout call it themselves.
 */
export async function readCheckoutStatus(
  client: QueryClientContract = db.connection()
): Promise<CheckoutStatus> {
  const rows: { key: string; value: unknown }[] = await client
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
  const now = Date.now()
  if (cached && now - cached.readAt < CHECKOUT_STATUS_TTL_MS) return cached.status
  if (failedAt !== null && now - failedAt < CHECKOUT_STATUS_RETRY_MS) {
    return cached?.status ?? ENABLED
  }
  if (refreshing) return refreshing
  const started = epoch
  const read: Promise<CheckoutStatus> = readCheckoutStatus()
    .then(
      (status) => {
        if (epoch === started) {
          cached = { status, readAt: Date.now() }
          failedAt = null
        }
        return status
      },
      (error: unknown) => {
        if (epoch === started) {
          failedAt = Date.now()
          const code = (error as { code?: unknown } | null)?.code
          logger.error(
            {
              event: 'platform.checkout_status_failed',
              error_class: error instanceof Error ? error.constructor.name : typeof error,
              sql_state: typeof code === 'string' ? code : null,
            },
            'the checkout status could not be read'
          )
        }
        return cached?.status ?? ENABLED
      }
    )
    .finally(() => {
      if (refreshing === read) refreshing = null
    })
  refreshing = read
  return read
}

/*
 * The kill switch as `quoteCheckout` (R1-S part 4e) and, from part 4f, `placeOrder` meet it
 * (docs/06 §5.2, 05 §4.1; 01 FR-ADM-010, 02 AC-J05-14): while `checkout_enabled` is false the
 * call answers 503 `PROVIDER_UNAVAILABLE` with the `maintenance_banner` text as `detail`, and
 * with the problem catalog's own detail when the text is empty. Never a `Retry-After`: the
 * switch is an incident stop, not a provider outage. The read is not the page cache above (a
 * switch thrown after a breach must stop the next call, not the next 60 seconds); a failed read
 * is the caller's failure, not "enabled", since a call that cannot see the switch must not pass it.
 */
export async function assertCheckoutOpen(client?: QueryClientContract) {
  const status = await readCheckoutStatus(client)
  if (!status.enabled) {
    throw new DomainError('PROVIDER_UNAVAILABLE', {
      detail: status.banner === '' ? undefined : status.banner,
    })
  }
}

// Forgets the cached read and any retry window. Tests call it after they change either setting, and after they roll back.
export function resetCheckoutStatusCache() {
  epoch += 1
  cached = null
  failedAt = null
  refreshing = null
}
