/*
 * The two fields a log line holds about an error whose message must not be logged (docs/09
 * §7; docs/07 §4.8 "One answer"): the error's class and, for a database error, its SQLSTATE.
 * A message can quote a value, an address or an ID, so it is never one of them. `sql_state` is
 * the error's `code` when that is text, which is where a database error carries its SQLSTATE,
 * and null for anything else, so the helper answers the same two members for any thrown value
 * (an `Error`, a string, `undefined`). A line adds these to its own event and nothing more
 * about the error.
 */
export function errorLogFields(error: unknown): { error_class: string; sql_state: string | null } {
  const code = (error as { code?: unknown } | null)?.code
  return {
    error_class: error instanceof Error ? error.constructor.name : typeof error,
    sql_state: typeof code === 'string' ? code : null,
  }
}

/*
 * Whether a SQLSTATE says a transaction only lost a race for a lock: a lock timeout (55P03) or a
 * deadlock that was not retried (40P01). A step that fails so is expected to succeed the next
 * time and is logged at `warn`; anything else is a broken step and is logged at `error`. A
 * caller whose errors can also be lost races of its own (the cart merge's 409) says so itself.
 */
export function isLostRace(sqlState: string | null): boolean {
  return sqlState === '55P03' || sqlState === '40P01'
}
