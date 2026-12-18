/*
 * Who the customer of a chat call is (docs/07 §4.6 "Guests in chat"; docs/06 §13.8 "Guests";
 * chat part C3): the signed-in user, or, with no signed-in user, the guest browser that the
 * `dn_chat` cookie names, with the email it has verified, if any. A user comes first, whatever
 * cookie the browser holds. `whereCustomer` (`internal/customer_scope.ts`) turns it into the one
 * rule that says which conversations it reaches; no other code compares a conversation's
 * customer columns.
 *
 * `visitorId` is the `chat_visitors` row's ID, which no answer, signal or log line carries.
 * `verifiedEmail` is that row's `verified_email`, lower-cased, or null until the browser has
 * proved an address.
 */
export type ChatCustomer =
  | { kind: 'user'; userId: string }
  | { kind: 'guest'; visitorId: string; verifiedEmail: string | null }
