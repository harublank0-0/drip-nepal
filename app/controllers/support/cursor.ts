import { createHash } from 'node:crypto'
import type { HttpContext } from '@adonisjs/core/http'
import { DomainError } from '#exceptions/domain_error'

/*
 * Cursor lists (docs/06 §6.2, §6.3). A list names its sort and its closed
 * parameter list; anything else in the query string, a `limit` outside 1 to
 * 100, or a cursor that does not decode, names another sort or was made for
 * other filters is 400 `INVALID_QUERY_PARAMETER`. The cursor is base64url of
 * `{"v":1,"s":"<sort>","k":[<sort value>,"<id>"],"f":"<8 hex>"}`, where `k`
 * is the last row's sort value (a timestamp as an RFC 3339 string with
 * microseconds) and ID, and `f` hashes the canonical filter set. Cursors are
 * not signed: a forged one only moves the start inside a query that is
 * already scoped to the caller.
 */

export type Seek = { key: string; id: string }

export type ListRequest = {
  limit: number
  seek: Seek | null
  meta: (last: Seek | null) => { limit: number; next_cursor: string | null }
}

const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i

export function invalidParameter(parameter: string, message: string) {
  return invalidParameters([{ parameter, message }])
}

// Several parameters at fault, one `invalid` item each (docs/06 §6.3); the first gives the detail.
export function invalidParameters(problems: readonly { parameter: string; message: string }[]) {
  return new DomainError('INVALID_QUERY_PARAMETER', {
    detail: problems[0].message,
    errors: problems.map((problem) => ({
      field: problem.parameter,
      code: 'invalid',
      message: problem.message,
    })),
  })
}

// A closed parameter list without a cursor (docs/06 §6.3): any other parameter is 400.
export function closedQuery(ctx: HttpContext, parameters: readonly string[]) {
  for (const name of Object.keys(ctx.request.qs())) {
    if (!parameters.includes(name)) throw invalidParameter(name, 'Unknown query parameter.')
  }
}

// One query parameter, at most once.
function single(ctx: HttpContext, name: string): string | undefined {
  const value = ctx.request.qs()[name]
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw invalidParameter(name, 'Send this parameter once.')
  return value
}

// A filter limited to `values`; `fallback` when it is absent.
export function oneOf<T extends string>(
  ctx: HttpContext,
  name: string,
  values: readonly T[],
  fallback?: T
): T | undefined {
  const value = single(ctx, name)
  if (value === undefined) return fallback
  if (!(values as readonly string[]).includes(value)) {
    throw invalidParameter(name, `Use one of: ${values.join(', ')}.`)
  }
  return value as T
}

// PostgreSQL refuses a NUL in text, which used to answer 500; the other controls are never typed into a search.
// eslint-disable-next-line no-control-regex -- control characters are what this refuses
const CONTROL = /[\u0000-\u001f\u007f]/

/*
 * A free-text filter, trimmed, of 1 to `max` characters (`q` of docs/06 §6.3), without a
 * control character, as the public listing's `q` (400 `INVALID_QUERY_PARAMETER`, T-CAT-010,
 * T-INV-009). The trim removes the ones that end the value, such as a trailing newline.
 */
export function textFilter(ctx: HttpContext, name: string, max: number) {
  const value = single(ctx, name)
  if (value === undefined) return undefined
  const trimmed = value.trim()
  if (trimmed.length < 1 || [...trimmed].length > max) {
    throw invalidParameter(name, `Send 1 to ${max} characters.`)
  }
  if (CONTROL.test(trimmed)) {
    throw invalidParameter(name, 'Send letters, numbers and punctuation only.')
  }
  return trimmed
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/

/*
 * A date-only filter (`from`, `to` of docs/06 §3.3 and §6.3): `YYYY-MM-DD` naming a
 * real calendar day, which reads back the same through `Date`, so a 13th month or a
 * 30 February is 400 rather than a 500 from PostgreSQL. A year before
 * `FIRST_FILTER_YEAR` is 400 too: no order is that old, and `Date.UTC` reads a year
 * from 0 to 99 as 1900 to 1999, so `kathmanduDayStart` would move such a day by
 * centuries (year 0, which PostgreSQL does not have, included). A year up to 9999 is
 * taken. The caller turns it into an instant (Asia/Kathmandu, `kathmanduDayStart`).
 */
const FIRST_FILTER_YEAR = 2000

export function dateFilter(ctx: HttpContext, name: string) {
  const value = single(ctx, name)
  if (value === undefined) return undefined
  const day = new Date(`${value}T00:00:00.000Z`)
  if (
    !DATE_ONLY.test(value) ||
    Number(value.slice(0, 4)) < FIRST_FILTER_YEAR ||
    Number.isNaN(day.getTime()) ||
    day.toISOString().slice(0, 10) !== value
  ) {
    throw invalidParameter(name, `Send a date as YYYY-MM-DD, from ${FIRST_FILTER_YEAR}-01-01.`)
  }
  return value
}

// Asia/Kathmandu is UTC+05:45 all year (no daylight saving).
const KATHMANDU_OFFSET_MS = (5 * 60 + 45) * 60 * 1000

/*
 * The instant a Kathmandu calendar day starts, `days` days after the `YYYY-MM-DD`
 * date `day` (a date `dateFilter` accepted): `from` is the start of its day and
 * `to` the start of the next one, a half-open UTC range (docs/06 §3.3).
 */
export function kathmanduDayStart(day: string, days = 0) {
  const [year, month, date] = day.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, date + days) - KATHMANDU_OFFSET_MS)
}

export function uuidFilter(ctx: HttpContext, name: string) {
  const value = single(ctx, name)
  if (value !== undefined && !UUID.test(value)) throw invalidParameter(name, 'Send a UUID.')
  return value?.toLowerCase()
}

// A timestamp sort value as the queries write it: RFC 3339 UTC with microseconds.
const TIMESTAMP_KEY = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/

/*
 * Whether `value` has the shape above and names a real instant: the date and time
 * read back the same through `Date`, so a 13th month, a 30 February or a 25th hour
 * is refused here as 400 rather than reaching PostgreSQL's `timestamptz` cast as a
 * 500 (R1-S part 5c review).
 */
const isTimestampKey = (value: string) => {
  // PostgreSQL has no year 0, which `Date` would accept.
  if (!TIMESTAMP_KEY.test(value) || value.startsWith('0000-')) return false
  const instant = new Date(`${value.slice(0, 19)}Z`)
  return (
    !Number.isNaN(instant.getTime()) && instant.toISOString().slice(0, 19) === value.slice(0, 19)
  )
}

// A cursor list's page size when no `limit` is sent and the list names no other (docs/06 §6.2).
const DEFAULT_LIMIT = 25

export function listRequest(
  ctx: HttpContext,
  spec: {
    sort: string
    // `timestamp` keys are checked before they reach SQL; `text` keys are bound as they are, once
    // `decode` has refused a NUL in them (PostgreSQL refuses it in text and the request would
    // answer 500). Other control characters pass: a key is a stored value, such as a branch name
    // the courier sent, and its own cursor must still page.
    keyKind: 'timestamp' | 'text'
    parameters: readonly string[]
    filters: Record<string, unknown>
    // The page size when no `limit` is sent; 25 unless a list's own document says another (06 §6.2).
    defaultLimit?: number
  }
): ListRequest {
  const known = new Set(['cursor', 'limit', ...spec.parameters])
  for (const name of Object.keys(ctx.request.qs())) {
    if (!known.has(name)) throw invalidParameter(name, 'Unknown query parameter.')
  }
  const limitText = single(ctx, 'limit')
  const defaultLimit = spec.defaultLimit ?? DEFAULT_LIMIT
  const limit = limitText === undefined ? defaultLimit : Number(limitText)
  if (!/^\d{1,3}$/.test(limitText ?? String(defaultLimit)) || limit < 1 || limit > 100) {
    throw invalidParameter('limit', 'Send a limit from 1 to 100.')
  }
  const f = filterHash(spec.filters)
  const cursorText = single(ctx, 'cursor')
  const seek = cursorText === undefined ? null : decode(cursorText, spec.sort, f, spec.keyKind)
  return {
    limit,
    seek,
    meta: (last) => ({ limit, next_cursor: cursorAfter(spec, last) }),
  }
}

// The canonical filter set a cursor is made for, as 8 hex characters (a cursor of other filters is refused).
function filterHash(filters: Record<string, unknown>) {
  const canonical = Object.entries(filters)
    .filter(([, value]) => value !== undefined && value !== null)
    .sort(([a], [b]) => a.localeCompare(b))
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex').slice(0, 8)
}

/*
 * The cursor of the page after one that ended at `last`, or null when there is none: what
 * `listRequest`'s `meta` makes, for a list that is not read from the request's own query. The
 * seller's Messages page makes the open conversation's with it, since its own `cursor` and `limit`
 * are the conversation list's, and the cursor works on `listShopConversationMessages` all the same.
 */
export function cursorAfter(
  spec: { sort: string; filters: Record<string, unknown> },
  last: Seek | null
): string | null {
  if (!last) return null
  const f = filterHash(spec.filters)
  return Buffer.from(JSON.stringify({ v: 1, s: spec.sort, k: [last.key, last.id], f })).toString(
    'base64url'
  )
}

function decode(text: string, sort: string, f: string, keyKind: 'timestamp' | 'text'): Seek {
  let value: unknown
  try {
    value = JSON.parse(Buffer.from(text, 'base64url').toString('utf8'))
  } catch {
    throw invalidParameter('cursor', 'This cursor is not one this list made.')
  }
  if (typeof value !== 'object' || value === null) {
    throw invalidParameter('cursor', 'This cursor is not one this list made.')
  }
  const cursor = value as { v?: unknown; s?: unknown; k?: unknown; f?: unknown }
  const k = cursor.k
  if (
    cursor.v !== 1 ||
    cursor.s !== sort ||
    cursor.f !== f ||
    !Array.isArray(k) ||
    k.length !== 2 ||
    typeof k[0] !== 'string' ||
    k[0].length > 200 ||
    k[0].includes('\u0000') ||
    (keyKind === 'timestamp' && !isTimestampKey(k[0])) ||
    typeof k[1] !== 'string' ||
    !UUID.test(k[1])
  ) {
    throw invalidParameter(
      'cursor',
      'This cursor is not one this list made, or its filters changed.'
    )
  }
  return { key: k[0], id: k[1] }
}

/*
 * A list page's answer to a query parameter it refuses (docs/08 §7.2, the
 * page equivalent of 400 `INVALID_QUERY_PARAMETER`): the page's own path
 * with that parameter left out and the others kept, or null when `error`
 * is not such a refusal. The query parser reads `status[]=x` and
 * `status[a]=x` as `status`, so every key of that root goes; should
 * nothing go (a shape the parser reads in some other way), the whole query
 * does, so the redirect never points back at the same URL. A cursor made
 * for the filters left in its query is refused on the next pass, so a page
 * settles in at most two redirects.
 */
export function pathWithoutRefused(ctx: HttpContext, error: unknown): string | null {
  if (!(error instanceof DomainError) || error.problemCode !== 'INVALID_QUERY_PARAMETER') {
    return null
  }
  const refused = error.options.errors?.[0]?.field
  const query = new URLSearchParams(ctx.request.parsedUrl.query ?? '')
  const keys = [...new Set(query.keys())]
  const gone = refused ? keys.filter((key) => key === refused || key.startsWith(`${refused}[`)) : []
  const rest =
    gone.length === 0
      ? ''
      : new URLSearchParams([...query].filter(([key]) => !gone.includes(key))).toString()
  return ctx.request.url() + (rest ? `?${rest}` : '')
}
