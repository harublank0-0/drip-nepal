/*
 * The queues the `cart` module hosts (docs/03 §9; payloads carry
 * identifiers only, docs/04a §15.5). Senders reach them by name through
 * `sendJob`.
 *
 * - `cart.expire_abandoned`: daily at 02:00, moves the active carts past
 *   `expires_at` to `abandoned` (docs/04a §10.1; `jobs/expire_abandoned.ts`,
 *   R1-S part 4b). The schedule sends it with no payload.
 */
declare module '#modules/platform/jobs' {
  interface JobPayloads {
    'cart.expire_abandoned': Record<string, never>
  }
}

export {}
