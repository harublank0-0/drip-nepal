import { isStaleToken, type Problem } from '../api/problem.js'
import { retryAfterRefresh } from './retry_after_refresh.js'

/*
 * A guest's "Cancel order" (docs/06 §13.4, docs/08 §8.3; T-UI-089, T-ORD-114). The server cancels
 * only for a browser whose session lists the order, and answers any other the same 404 as a wrong
 * number (07 §4.6). A guest's session ends after 2 idle hours, and the next one lists nothing: the
 * cancel gets a 403 when it is the first call since, and that 404 when something else brought the
 * new session first (the chat on the page, another tab, an earlier press with a mistyped number).
 * So on either answer the order is looked up with the number typed, once for a press, which puts it
 * back in the session, and the same cancel goes out again. What the lookup answers instead is the
 * answer: its 404 is a wrong number, its 429 a wait.
 */
export const cancelAsGuest = <T>(
  cancel: () => Promise<T>,
  io: { problemOf: (error: unknown) => Problem | null; lookUp: () => Promise<unknown> }
): (() => Promise<T>) =>
  retryAfterRefresh(cancel, {
    isStale: (error) => {
      const problem = io.problemOf(error)
      return problem !== null && (isStaleToken(problem) || problem.code === 'NOT_FOUND')
    },
    refresh: async () => {
      await io.lookUp()
      return true
    },
  })
