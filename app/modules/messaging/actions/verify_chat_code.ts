import { hmacKeys } from '#config/crypto'
import { DomainError } from '#exceptions/domain_error'
import { CHAT_CODE_MAX_TRIES, chatCodeMatches } from '#modules/messaging/domain/chat_code'
import { lockKnownVisitor } from '#modules/messaging/internal/chat_visitor'
import { withTx } from '#modules/platform/tx'

/*
 * `verifyChatCode` (docs/06 §13.8 "Email codes"; 07 §3.8 "Chat's email code"; 04a §14.7; 02 J-22;
 * chat part C3): the guest enters the code that came by email, and this browser then holds the
 * address: every guest conversation under it opens here (07 §4.6), but one that the shop has
 * blocked and whose block does not follow the customer (`whereCustomer`; chat part C6). Not ⚷ (06
 * §7.7): a repeat after a lost answer is 422 and leaves the browser verified. The controller has
 * checked the caller (a known browser), the chat switch and the body (a well-formed code).
 *
 * One transaction, which commits whatever the answer is, since the count of a wrong try must
 * outlive it: `withTx` rolls back when its callback throws, so the callback returns the outcome
 * and the 422 is thrown after the commit.
 *
 * 1. The browser's row, locked `FOR NO KEY UPDATE`, else 401 `UNAUTHENTICATED` when it is gone (a
 *    sign-in deleted it), with nothing written. Tries of one browser, in any number of tabs,
 *    queue on it and run one after the other, and so run in front of the codes, in the order in
 *    which a delete of the browser's row removes them (04a §14.7 "Lock order").
 * 2. The try is counted before anything is compared, by one conditional `UPDATE … RETURNING`:
 *    this browser's live code for this address, not used, replaced or expired, with fewer than
 *    five tries. No row is one answer, whatever the reason: a code that another browser asked
 *    for, one asked for another address, one used up or out of tries, and a browser that asked
 *    for none. The column allows no more than five, so of any number of tries at once at most
 *    five are compared, whichever holds the right code.
 * 3. The code's HMAC is compared with the stored one in constant time. The right code is used up in
 *    the same transaction, and its address becomes the browser's `verified_email`, with
 *    `verified_at`, in place of an earlier one: the browser holds one address, and the chats under
 *    the first that other browsers started stop opening here (07 §4.6). The right code also proves
 *    the address for every guest conversation under it at that moment (chat part C4; docs/07 §4.6
 *    "What proves a guest's address"): those that are not proved yet are locked
 *    `ORDER BY id FOR UPDATE`, after the browser's row, as the delete of a browser's row and the
 *    move into an account lock theirs (04a §14.4 "Locks"), and then `guest_email_proved_at` is set.
 *    A conversation that is proved already keeps its time and is not locked. One that the shop has
 *    blocked is marked as any other, for its emails: a proof that comes after the block changes
 *    nothing of the block. A wrong code proves none. The reply emails of those chats are no longer
 *    limited.
 * 4. Anything else is 422 `VALIDATION_FAILED` with `code_incorrect` on `code`, the same body for
 *    every code that does not work (the item code of a wrong TOTP code), after the commit.
 *
 * Nothing is logged: neither the code nor the address leaves this function.
 */
export type VerifyChatCodeCommand = {
  visitorId: string
  // Normalised by the validator (trimmed, lower-cased), and the code after trimming.
  email: string
  code: string
}

// The guest conversations under an address that nobody has proved, in `id` order, as the other
// transactions that lock several take them. One that is proved needs no mark, so no lock.
const LOCK_CHATS_UNDER_ADDRESS = `SELECT id FROM conversations
  WHERE customer_user_id IS NULL AND guest_email = ? AND guest_email_proved_at IS NULL
  ORDER BY id FOR UPDATE`

// The rows are locked and were not proved when they were read, so no guard is needed here.
const PROVE_CHATS = `UPDATE conversations SET guest_email_proved_at = now() WHERE id = ANY(?::uuid[])`

const INCORRECT_MESSAGE = "That code didn't work. Check it, or ask for a new one."

type Outcome = 'verified' | 'incorrect'

export async function verifyChatCode(command: VerifyChatCodeCommand): Promise<void> {
  const outcome = await withTx(async (trx): Promise<Outcome> => {
    const visitor = await lockKnownVisitor(trx, { id: command.visitorId }, 'no_key_update')

    const tried = await trx.rawQuery(
      `UPDATE chat_email_codes SET attempts = attempts + 1
        WHERE visitor_id = ? AND email = ?
          AND consumed_at IS NULL AND expires_at > now() AND attempts < ?
    RETURNING id, code_hash`,
      [visitor.id, command.email, CHAT_CODE_MAX_TRIES]
    )
    const row: { id: string; code_hash: Buffer } | undefined = tried.rows[0]
    if (!row || !chatCodeMatches(hmacKeys.chatCode.release(), command.code, row.code_hash)) {
      return 'incorrect'
    }

    await trx.rawQuery('UPDATE chat_email_codes SET consumed_at = now() WHERE id = ?', [row.id])
    await trx.rawQuery(
      'UPDATE chat_visitors SET verified_email = ?, verified_at = now() WHERE id = ?',
      [command.email, visitor.id]
    )
    const chats: { rows: { id: string }[] } = await trx.rawQuery(LOCK_CHATS_UNDER_ADDRESS, [
      command.email,
    ])
    if (chats.rows.length > 0) {
      await trx.rawQuery(PROVE_CHATS, [chats.rows.map((chat) => chat.id)])
    }
    return 'verified'
  })

  if (outcome === 'incorrect') {
    throw new DomainError('VALIDATION_FAILED', {
      detail: INCORRECT_MESSAGE,
      errors: [{ field: 'code', code: 'code_incorrect', message: INCORRECT_MESSAGE }],
    })
  }
}
