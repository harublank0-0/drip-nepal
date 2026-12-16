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
