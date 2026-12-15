import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import transmit from '@adonisjs/transmit/services/main'
import { InvariantViolation } from '#exceptions/programming_errors'

/*
 * Live updates, the module-free parts (ADR-0021 (proposed), docs/01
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
const SIGNAL_VALUE = /^[A-Za-z0-9_-]{1,64}$/

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/*
 * Refuses a signal that could carry text: it must be a plain object of 1 to 8
 * members, each a string of 1 to 64 letters, digits, `_` or `-`. A violation
 * is a bug of the caller, so it throws `InvariantViolation` (docs/09 §5.1); its
 * message names the member, never the value.
 */
export function assertLiveSignal(signal: unknown): asserts signal is LiveSignal {
  if (!isPlainObject(signal)) {
    throw new InvariantViolation('A live signal is a plain object')
  }
  const entries = Object.entries(signal)
  if (entries.length < 1 || entries.length > MAX_SIGNAL_MEMBERS) {
    throw new InvariantViolation(`A live signal has 1 to ${MAX_SIGNAL_MEMBERS} members`)
  }
  for (const [key, value] of entries) {
    if (typeof value !== 'string' || !SIGNAL_VALUE.test(value)) {
      throw new InvariantViolation(
        `Live signal member "${key}" is not a string of 1 to 64 letters, digits, "_" or "-"`
      )
    }
  }
}

/*
 * Broadcasts `signal` on `channel` once the transaction has committed, and
 * never when it rolls back, so a page is never told of a change that did not
 * happen (ADR-0010's rule for jobs, applied to the stream). The signal is
 * checked now, where the caller can see the mistake, and copied, so a later
 * change to the caller's object cannot alter what is sent.
 */
export function broadcastAfterCommit(
  trx: TransactionClientContract,
  channel: string,
  signal: LiveSignal
): void {
  assertLiveSignal(signal)
  const payload = { ...signal }
  trx.after('commit', () => {
    transmit.broadcast(channel, payload)
  })
}

// A segment of a channel pattern: a word, or `:name` for the part that varies.
const LITERAL_SEGMENT = /^[A-Za-z0-9_-]+$/
const PARAM_SEGMENT = /^:[A-Za-z][A-Za-z0-9_]*$/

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
  const expected = pattern.split('/')
  if (!expected.every((part) => LITERAL_SEGMENT.test(part) || PARAM_SEGMENT.test(part))) {
    return false
  }
  const actual = channel.split('/')
  if (actual.length !== expected.length) return false
  return expected.every((part, index) =>
    part.startsWith(':')
      ? actual[index].length > 0 && !actual[index].startsWith(':')
      : actual[index] === part
  )
}
