import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import logger from '@adonisjs/core/services/logger'
import transmit from '@adonisjs/transmit/services/main'
import { InvariantViolation } from '#exceptions/programming_errors'
import { isSavepoint } from '#modules/platform/tx'

/*
 * Live updates, the module-free parts (ADR-0021, docs/01
 * FR-SHOP-015, docs/07 §4.5): the signal a page is told, the rule that ties a
 * channel to its pattern, and the broadcast that waits for the commit.
 */

/*
 * A live signal: IDs and fixed words only, never message text (docs/07 §4.5).
 * A page that hears one asks the JSON API for what changed, as any page does,
 * so the stream carries nothing a reader of it could not already guess.
 */
export type LiveSignal = Readonly<Record<string, string>>

const MAX_SIGNAL_MEMBERS = 8
// A UUID, a state word or a snake_case type: no space, no punctuation that reads as text.
// Keys and values are held to the same shape.
const ID_SHAPED = /^[A-Za-z0-9_-]{1,64}$/

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/*
 * Refuses a signal that could carry text: it must be a plain object of 1 to 8
 * members, each key and each value a string of 1 to 64 letters, digits, `_` or
 * `-` ("ID-shaped"). A violation is a bug of the caller, so it throws
 * `InvariantViolation` (docs/09 §5.1); its message says which rule failed and
 * the member's position, and quotes neither a key nor a value, since either
 * could be the text the rule keeps out of the log.
 */
export function assertLiveSignal(signal: unknown): asserts signal is LiveSignal {
  if (!isPlainObject(signal)) {
    throw new InvariantViolation('A live signal is a plain object')
  }
  const entries = Object.entries(signal)
  if (entries.length < 1 || entries.length > MAX_SIGNAL_MEMBERS) {
    throw new InvariantViolation(`A live signal has 1 to ${MAX_SIGNAL_MEMBERS} members`)
  }
  entries.forEach(([key, value], index) => {
    if (!ID_SHAPED.test(key)) {
      throw new InvariantViolation(
        `Member ${index + 1} of a live signal has a key that is not an ID-shaped string`
      )
    }
    if (typeof value !== 'string' || !ID_SHAPED.test(value)) {
      throw new InvariantViolation(
        `Member ${index + 1} of a live signal has a value that is not an ID-shaped string`
      )
    }
  })
}

/*
 * Broadcasts `signal` on `channel` once the transaction has committed, and
 * never when it rolls back, so a page is never told of a change that did not
 * happen (ADR-0010's rule for jobs, applied to the stream). The signal is
 * checked now, where the caller can see the mistake, and copied, so a later
 * change to the caller's object cannot alter what is sent.
 *
 * `trx` is the client `withTx` passes, never a savepoint client of
 * `withSavepoint`: Lucid runs a nested client's `after('commit')` hooks when
 * the savepoint is released, before the outer commit and even if the outer
 * transaction later rolls back, which would tell a page of a change that did
 * not happen. A savepoint is refused with `InvariantViolation`.
 *
 * Called from the worker process, it reaches nobody (no streams there;
 * `transport: null`), so signals come from web actions only, until a
 * transport is added (ADR-0021).
 *
 * The hook never throws. Lucid catches an error thrown by an after-commit
 * hook, drops it and skips the hooks after it, so a failed broadcast would
 * lose this signal and every later one of the transaction without a trace.
 * A failure is logged instead, at `error`, as `live.broadcast_failed` with
 * the error's class only: never the channel, which holds an ID, nor the
 * payload.
 */
export function broadcastAfterCommit(
  trx: TransactionClientContract,
  channel: string,
  signal: LiveSignal
): void {
  assertLiveSignal(signal)
  if (isSavepoint(trx)) {
    throw new InvariantViolation('broadcastAfterCommit needs the withTx client, not a savepoint')
  }
  const payload = { ...signal }
  trx.after('commit', () => {
    try {
      transmit.broadcast(channel, payload)
    } catch (error) {
      logger.error(
        {
          event: 'live.broadcast_failed',
          error_class: error instanceof Error ? error.constructor.name : typeof error,
        },
        'a live signal could not be broadcast'
      )
    }
  })
}

// A segment of a channel pattern: a word, or `:name` for the part that varies.
const LITERAL_SEGMENT = /^[A-Za-z0-9_-]+$/
const PARAM_SEGMENT = /^:[A-Za-z][A-Za-z0-9_]*$/

// Whether every segment of `pattern` is a word or a plain `:name`: the only patterns `matchesLiveChannel` reads.
function patternReadable(pattern: string): boolean {
  return pattern.split('/').every((part) => LITERAL_SEGMENT.test(part) || PARAM_SEGMENT.test(part))
}

/*
 * Refuses a channel pattern that `matchesLiveChannel` cannot read: a `*` or `?`, a `.` suffix, an
 * empty segment (so also a leading or a trailing slash) and a `:` with no name. Such a pattern
 * matches no channel there, so a rule written for it would guard nothing the application lets in,
 * while Transmit's own matcher, which reads more forms, might still tie channels to it. A pattern
 * is code, not a value, so a violation is a bug of the code that lists it (`InvariantViolation`,
 * docs/09 §5.1), and the message names the pattern. `registerLiveChannelRules` in start/live.ts
 * checks each pattern of the table with it before registering any.
 */
export function assertLiveChannelPattern(pattern: string): void {
  if (!patternReadable(pattern)) {
    throw new InvariantViolation(
      `The live channel pattern "${pattern}" is not one matchesLiveChannel can read: each segment must be a word or a :name`
    )
  }
}

/*
 * Whether `channel` is exactly an instance of `pattern` (`chat/shops/:shopId`):
 * the same number of segments split on `/`, each literal segment equal, each
 * `:param` segment not empty and not itself starting with `:`. Nothing else
 * counts: no leading or trailing slash, no empty or extra segment, and no
 * pattern in place of a name (a channel is a concrete name, so `chat/shops/:shopId`
 * is not a channel of its own pattern).
 *
 * Transmit ties a channel to a rule with its own matcher (`matchit`), which
 * is looser: it drops one leading and one trailing slash, and lets a `:param`
 * be empty. When Transmit ties no rule to a channel it lets the subscribe
 * through, so the application refuses first, with this stricter test; the
 * answer to Transmit is then never less strict than Transmit's own. This test
 * never accepts what Transmit would not tie to the pattern:
 * - a pattern is read only when every segment is a word or a plain `:name`
 *   (the forms `matchit` reads the same way: no `*`, `?`, `.` suffix or empty
 *   segment), else it matches nothing;
 * - an accepted channel has as many segments as the pattern and none empty
 *   (a literal is a non-empty word, a param must be non-empty), so it starts
 *   and ends with no slash and `matchit`'s trimming changes nothing;
 * - `matchit` then splits it on `/` into the same segments, finds each static
 *   segment equal, and takes each `:name` segment, which has no suffix, for
 *   any text. The extra refusal of a segment that starts with `:` only makes
 *   this test stricter than `matchit`, the safe direction.
 */
export function matchesLiveChannel(channel: string, pattern: string): boolean {
  if (!patternReadable(pattern)) return false
  const expected = pattern.split('/')
  const actual = channel.split('/')
  if (actual.length !== expected.length) return false
  return expected.every((part, index) =>
    part.startsWith(':')
      ? actual[index].length > 0 && !actual[index].startsWith(':')
      : actual[index] === part
  )
}

/*
 * Whether one channel could belong to both patterns: they have the same number
 * of segments and, at every position, the segments are equal literals or at
 * least one of them is a `:param`. Transmit guards a channel with one rule
 * only, the one its matcher finds first, so for a channel of two overlapping
 * patterns the matcher's order would decide which rule guards it. Rules must
 * not overlap (`assertLiveChannelPatternsDisjoint`).
 */
export function liveChannelPatternsOverlap(a: string, b: string): boolean {
  const left = a.split('/')
  const right = b.split('/')
  if (left.length !== right.length) return false
  return left.every(
    (part, index) => part.startsWith(':') || right[index].startsWith(':') || part === right[index]
  )
}

/*
 * Refuses a list of rule patterns of which two overlap, naming both patterns
 * (a bug of the code that lists them, so `InvariantViolation`, docs/09 §5.1).
 * `registerLiveChannelRules` in start/live.ts calls it, with `assertLiveChannelPattern`,
 * before it registers any rule.
 */
export function assertLiveChannelPatternsDisjoint(patterns: readonly string[]): void {
  patterns.forEach((pattern, index) => {
    for (const other of patterns.slice(index + 1)) {
      if (liveChannelPatternsOverlap(pattern, other)) {
        throw new InvariantViolation(
          `The live channel patterns "${pattern}" and "${other}" overlap: a channel of both would not say which rule guards it`
        )
      }
    }
  })
}
