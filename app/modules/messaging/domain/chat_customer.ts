/*
 * Who the customer of a chat call is (docs/07 §4.6 "Guests in chat"; docs/06 §13.8 "Guests";
 * chat part C3): the signed-in user, or, with no signed-in user, the guest browser that the
 * `dn_chat` cookie names, with the email it has verified, if any, and the conversations that links
 * in emails have opened in it (chat part C4). A user comes first, whatever cookie the browser
 * holds. `whereCustomer` (`internal/customer_scope.ts`) turns it into the one rule that says which
 * conversations it reaches; no other code compares a conversation's customer columns.
 *
 * `visitorId` is the `chat_visitors` row's ID, which no answer, signal or log line carries.
 * `verifiedEmail` is that row's `verified_email`, lower-cased, or null until the browser has
 * proved an address. `openedIds` are the conversations of its `chat_visitor_openings` rows that
 * have not expired (docs/04a §14.8), read with the browser's row in one statement; an empty list
 * means none, and every caller that builds a guest says so. They are never taken from a request: an
 * ID in this list opens its conversation.
 */
export type ChatCustomer =
  | { kind: 'user'; userId: string }
  | {
      kind: 'guest'
      visitorId: string
      verifiedEmail: string | null
      openedIds: readonly string[]
    }
