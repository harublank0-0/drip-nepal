import logger from '@adonisjs/core/services/logger'
import db from '@adonisjs/lucid/services/db'
import type { QueryClientContract } from '@adonisjs/lucid/types/database'
import { DomainError } from '#exceptions/domain_error'
import { errorLogFields } from '#modules/platform/log_fields'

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
export const GUEST_ORDERS_DEFAULT = 30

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
 * `guest_chats_per_network_hour` (docs/04a §15.1; 06 §9.1 `chat_start_guest_ip`; 00 A-70; chat part
 * C3): the conversations that guests of one client network may start in an hour, 1 to 50 (the
 * setting's CHECK), read where it is used as `guestOrdersPerNetworkHour` is, since mobile carriers
 * put many phones behind one address and the figure must be raisable without a deploy. The default
 * is the seeded value and applies when the key is not seeded.
 */
export const GUEST_CHATS_DEFAULT = 5

export async function guestChatsPerNetworkHour(
  client: QueryClientContract = db.connection()
): Promise<number> {
  const key = 'guest_chats_per_network_hour'
  return wholeNumberSetting(
    key,
    await settingIn<unknown>(client, key, GUEST_CHATS_DEFAULT),
    GUEST_CHATS_DEFAULT
  )
}

/*
 * `chat_codes_per_network_hour` (docs/04a §15.1; 06 §9.1 `chat_code_ip`; 00 A-72; chat part C6):
 * the email codes that guests of one client network may ask for in an hour, 1 to 100 (the
 * setting's CHECK), read where it is used as `guestChatsPerNetworkHour` is, and a setting for the
 * same reason. The default is the seeded value and applies when the key is not seeded.
 */
export const CHAT_CODES_DEFAULT = 10

export async function chatCodesPerNetworkHour(
  client: QueryClientContract = db.connection()
): Promise<number> {
  const key = 'chat_codes_per_network_hour'
  return wholeNumberSetting(
    key,
    await settingIn<unknown>(client, key, CHAT_CODES_DEFAULT),
    CHAT_CODES_DEFAULT
  )
}

/*
 * `chat_retention_months` (docs/04a §15.1; 00 A-78; chat part C6): the months after its last
 * message for which a chat is kept, 6 to 60 (the setting's CHECK), read uncached. It decides what
 * is deleted for good, so it has no default, as the other settings have: without its row, or with
 * a value that is no whole number from 6 to 60, the answer is null, which means that no chat is
 * old enough to go, and the line says why at `warn`, without the value. A lost row must not
 * delete the chats that an operator chose to keep longer.
 */
const CHAT_RETENTION_MONTHS_MIN = 6
const CHAT_RETENTION_MONTHS_MAX = 60

function retentionProblem(value: unknown) {
  if (value === null) return 'missing'
  if (typeof value !== 'number') return 'not_a_number'
  if (!Number.isSafeInteger(value)) return 'not_a_whole_number'
  if (value < CHAT_RETENTION_MONTHS_MIN || value > CHAT_RETENTION_MONTHS_MAX) return 'out_of_range'
  return null
}

export async function chatRetentionMonths(
  client: QueryClientContract = db.connection()
): Promise<number | null> {
  const key = 'chat_retention_months'
  const value = await settingIn<unknown>(client, key, null)
  const problem = retentionProblem(value)
  if (problem === null) return value as number
  logger.warn(
    { event: 'platform.setting_malformed', key, problem },
    'the setting that says how long chats are kept has no value to trust, so no chat is deleted'
  )
  return null
}

/*
 * The switch of the order texts (docs/04a §15.1 `order_sms_enabled`; 01 FR-NOT-004), read
 * uncached where it is used: by `notifications.dispatch` before it makes a text's row and by
 * `notifications.send_sms` before it sends. On only when the stored value is exactly `true`,
 * as `readChatEnabled`: a missing or malformed value sends nothing.
 */
export async function orderSmsEnabled(
  client: QueryClientContract = db.connection()
): Promise<boolean> {
  return (await settingIn<unknown>(client, 'order_sms_enabled', false)) === true
}

/*
 * `order_sms_per_day` (docs/04a §15.1): the texts that may go out in 24 hours over all numbers,
 * 1 to 5000 (the setting's CHECK), read uncached. The default is the seeded value and applies
 * when the key is not seeded.
 */
export const ORDER_SMS_PER_DAY_DEFAULT = 300

export async function orderSmsPerDay(
  client: QueryClientContract = db.connection()
): Promise<number> {
  const key = 'order_sms_per_day'
  return wholeNumberSetting(
    key,
    await settingIn<unknown>(client, key, ORDER_SMS_PER_DAY_DEFAULT),
    ORDER_SMS_PER_DAY_DEFAULT
  )
}

/*
 * The cache of a setting that pages show (docs/04a §15.1 lets a read that moves no money and no
 * deadline be cached for at most 60 seconds, AC-FR-CHK-007-3). `settingCache` keeps the value
 * `read` returns for `SETTING_CACHE_TTL_MS` (30 seconds), so a change shows on every page within
 * 60 seconds even when the change reaches a web process just after a read, and a page render costs
 * no query in between. A read made while a refresh is running joins it, so a busy process asks
 * once per expiry. `read` is called from a promise callback, so a reader that throws before it
 * returns a promise gets the same fallback and retry window as one that rejects.
 *
 * A failed read never reaches the caller: a page renders through this, and its cause may be the
 * database. The answer is the last value read successfully, even though it has expired, so a
 * switch that was off stays off through a short outage, or `fallback` when none was read yet.
 * That answer holds for `SETTING_CACHE_RETRY_MS` (5 seconds) before the next read is tried, so
 * an outage costs one query per window, not one per page. The failure is logged once per window
 * under `failureEvent`, by the error's class and SQLSTATE code only (a message can quote a value
 * or an address).
 *
 * `reset` forgets the cached read and any retry window. Tests call it after they change a
 * setting, and after they roll back.
 */
const SETTING_CACHE_TTL_MS = 30_000
const SETTING_CACHE_RETRY_MS = 5_000

function settingCache<T>(
  read: () => Promise<T>,
  fallback: T,
  failureEvent: string,
  failureMessage = 'a platform setting could not be read'
): { get(): Promise<T>; reset(): void } {
  // The last value read successfully; kept past its expiry for a failed read to serve.
  let cached: { value: T; readAt: number } | null = null
  // When the last read failed, while its retry window is open.
  let failedAt: number | null = null
  let refreshing: Promise<T> | null = null
  // Counts resets, so a read that was running when one happened does not fill the cache.
  let epoch = 0

  async function get(): Promise<T> {
    const now = Date.now()
    if (cached && now - cached.readAt < SETTING_CACHE_TTL_MS) return cached.value
    if (failedAt !== null && now - failedAt < SETTING_CACHE_RETRY_MS) {
      return cached ? cached.value : fallback
    }
    if (refreshing) return refreshing
    const started = epoch
    const attempt: Promise<T> = Promise.resolve()
      .then(read)
      .then(
        (value) => {
          if (epoch === started) {
            cached = { value, readAt: Date.now() }
            failedAt = null
          }
          return value
        },
        (error: unknown) => {
          if (epoch === started) {
            failedAt = Date.now()
            logger.error({ event: failureEvent, ...errorLogFields(error) }, failureMessage)
          }
          return cached ? cached.value : fallback
        }
      )
      .finally(() => {
        if (refreshing === attempt) refreshing = null
      })
    refreshing = attempt
    return attempt
  }

  function reset() {
    epoch += 1
    cached = null
    failedAt = null
    refreshing = null
  }

  return { get, reset }
}

/*
 * The kill switch as pages show it (docs/04a §15.1 `checkout_enabled` and
 * `maintenance_banner`; 01 FR-ADM-010, AC-FR-ADM-010-1; 02 AC-J00-11; 08
 * §2.7 "Kill-switch banner"; R1-S part 4b), served by `settingCache` for
 * `CHECKOUT_STATUS_TTL_MS` (30 seconds) with a retry window of
 * `CHECKOUT_STATUS_RETRY_MS` (5 seconds). The operations that stop checkout
 * (parts 4e and 4f) read the setting in their own transaction (`settingIn`),
 * never this cache.
 *
 * `enabled` is false only when the setting is exactly `false`; a missing or
 * malformed value is "enabled", the seeded default. `banner` is the text, or
 * "" when there is none. A failed read with nothing read yet answers "enabled,
 * no banner".
 */
export type CheckoutStatus = { enabled: boolean; banner: string }

export const CHECKOUT_STATUS_TTL_MS = SETTING_CACHE_TTL_MS
export const CHECKOUT_STATUS_RETRY_MS = SETTING_CACHE_RETRY_MS

const ENABLED: CheckoutStatus = { enabled: true, banner: '' }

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

const checkoutCache = settingCache(
  () => readCheckoutStatus(),
  ENABLED,
  'platform.checkout_status_failed',
  'the checkout status could not be read'
)

export function checkoutStatus(): Promise<CheckoutStatus> {
  return checkoutCache.get()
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
  checkoutCache.reset()
}

/*
 * The chat switch (docs/04a §15.1 `chat_enabled` (proposed); 01 FR-SHOP-015, AC-FR-SHOP-015-10;
 * chat part C1). It is seeded `false`: chat stays off until its parts ship, and afterwards the
 * switch is an emergency off. Pages read it through `chatEnabled`, a cache of its own built as
 * the kill switch's is, for `CHAT_STATUS_TTL_MS` with a retry window of `CHAT_STATUS_RETRY_MS`;
 * the chat writes of later parts read the setting uncached with `readChatEnabled`, so a switch
 * thrown after an incident stops the next call.
 *
 * Chat is on only when the stored value is exactly `true`: a missing or malformed value is
 * "off", the safe side of a switch that opens a feature. A failed page read never turns chat
 * on: it serves the last value read, or `false` when none was.
 */
export const CHAT_STATUS_TTL_MS = SETTING_CACHE_TTL_MS
export const CHAT_STATUS_RETRY_MS = SETTING_CACHE_RETRY_MS

export async function readChatEnabled(
  client: QueryClientContract = db.connection()
): Promise<boolean> {
  return (await settingIn<unknown>(client, 'chat_enabled', false)) === true
}

/*
 * The chat switch as every chat write meets it (docs/06 §13.8 "Order of checks on a write";
 * chat part C2), after the signed-in check and before the body: while `chat_enabled` is off the
 * call answers 503 `PROVIDER_UNAVAILABLE` with the detail "Chat is paused." and no
 * `Retry-After`, as the kill switch answers (`assertCheckoutOpen`). The read is uncached, so a
 * switch thrown during an incident stops the next call, and a failed read is the caller's
 * failure, not "on": a call that cannot see the switch must not pass it. The reads of chat
 * check no switch.
 */
export async function assertChatOpen(client?: QueryClientContract) {
  if (!(await readChatEnabled(client))) {
    throw new DomainError('PROVIDER_UNAVAILABLE', { detail: 'Chat is paused.' })
  }
}

const chatCache = settingCache(
  () => readChatEnabled(),
  false,
  'platform.chat_status_failed',
  'the chat setting could not be read'
)

export function chatEnabled(): Promise<boolean> {
  return chatCache.get()
}

// Forgets the cached read and any retry window. Tests call it after they change the setting, and after they roll back.
export function resetChatEnabledCache() {
  chatCache.reset()
}
