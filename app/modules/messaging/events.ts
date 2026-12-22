/*
 * The queues the `messaging` module hosts (docs/03 §9, docs/09 §2.3 rule 4; chat parts C4 and C6);
 * a payload carries IDs only, never a message's text, a name or an address (docs/07 §3.8).
 *
 * - `messaging.message_waiting`: sent in the transaction of each new text message, of either side,
 *   to run 10 minutes later for the other side, the side to tell (`side`). It is `stately`, keyed
 *   `<conversation_id>:<side>`, so while a check waits another send is refused and the waiting
 *   check covers the newer message too (docs/06 §13.8 "Reply emails").
 * - `messaging.purge_expired`: the nightly deletion of old chats and of what they leave behind
 *   (docs/04a §14.4), sent by its schedule with no payload.
 */
declare module '#modules/platform/jobs' {
  interface JobPayloads {
    'messaging.message_waiting': { conversation_id: string; side: 'customer' | 'shop' }
    'messaging.purge_expired': Record<string, never>
  }
}

export {}
