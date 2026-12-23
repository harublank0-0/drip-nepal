/*
 * What the browser's API client sends again by itself (docs/08 §8.4 rules 2 and 3, docs/06 §5.4;
 * T-UI-087): a read whose answer was lost or was a passing server error, at most twice. Never a
 * write: one whose answer was lost may have been done, so only the person repeats it, under the
 * same `Idempotency-Key` where there is one. ky's own defaults repeat PUT and DELETE too. Never an
 * answer that says how long to wait (429, 503): the page shows the wait, and ky would sit it out
 * behind a button that says "Saving…".
 */
export const API_RETRY = {
  limit: 2,
  methods: ['get'],
  statusCodes: [408, 500, 502, 504],
  afterStatusCodes: [],
}
