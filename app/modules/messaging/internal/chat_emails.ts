import type { QueryClientContract, TransactionClientContract } from '@adonisjs/lucid/types/database'
import { accountByEmail, accountEmail } from '#modules/identity/queries'

/*
 * Who a reply email goes to, and how many it has already sent to an address that nobody has proved
 * (docs/06 §13.8 "Reply emails"; 07 §4.6 "What proves a guest's address"; 04a §14.4 "Locks"; chat
 * part C4). The check of `messaging.message_waiting` asks it under the conversation's row lock,
 * and the notification jobs ask `chatRecipient` again when the email is dispatched and sent. It
 * reads no message and no name: an address, an ID and a fact.
 *
 * The address is the one an email is written to: an account's, or the one a guest typed. It is
 * proved when the account's email is confirmed (`users.email_verified_at`) or, for a guest's chat,
 * when `guest_email_proved_at` of the conversation is set, which a right code, a press on an
 * emailed link, a take-over and a start by a browser that has verified the address do (07 §4.6).
 * Reading or writing in the browser that started a chat proves nothing here either.
 */
export type ChatRecipient = {
  // The account, or null for a guest.
  userId: string | null
  email: string
  proved: boolean
}

// The columns are aliased, so that the code below names no customer column (T-SEC-046's source check).
const READ_RECIPIENT = `SELECT customer_user_id AS account_id, guest_email AS address, guest_email_proved_at IS NOT NULL AS proved
     FROM conversations WHERE id = ?`

/*
 * The one who is to be written to about `conversationId`, or null when nobody is: the conversation
 * is gone, or its account may not sign in (suspended, deactivated or anonymised), whose address is
 * not written to. A conversation that has moved into an account is the account's, so the answer is
 * the account's address whenever the call is made: one email goes, to the address the chat has
 * then. `client` reads inside the caller's transaction (docs/09 §3.9).
 */
export async function chatRecipient(
  client: QueryClientContract,
  conversationId: string
): Promise<ChatRecipient | null> {
  const result = await client.rawQuery(READ_RECIPIENT, [conversationId])
  const row: { account_id: string | null; address: string | null; proved: boolean } | undefined =
    result.rows[0]
  if (!row) return null
  if (row.account_id !== null) {
    const account = await accountEmail(row.account_id, { client })
    if (!account || !account.maySignIn) return null
    return { userId: account.userId, email: account.email, proved: account.verified }
  }
  if (row.address === null) return null
  return { userId: null, email: row.address, proved: row.proved }
}

/*
 * The emails already claimed for one address that nobody has proved (docs/07 §4.6): the sum of
 * `customer_unproved_emails` over the guest chats under it that no one has proved, and over the
 * chats of the account that has this address while its email is not confirmed. One sum for each
 * address, whoever holds its chats, since a stranger can start several chats under an address and
 * sign up under it too.
 *
 * The transaction first takes the advisory lock of the address, `chat:unproved:<address>`
 * (transaction-scoped, released at the commit), so two checks of two chats under one address do
 * not both read two and both claim the third: the second reads after the first has committed. The
 * caller holds its conversation's row already, and takes no lock after this one (04a §14.4
 * "Locks"). `address` is in lower case.
 */
const SUM_UNPROVED = `SELECT COALESCE(sum(customer_unproved_emails), 0)::int AS total
     FROM conversations
    WHERE (customer_user_id IS NULL AND guest_email = ? AND guest_email_proved_at IS NULL)
       OR customer_user_id = ?::uuid`

// The nil UUID, which no account has: a binding cannot be null, and `customer_user_id = nil` matches no chat.
const NO_ACCOUNT = '00000000-0000-0000-0000-000000000000'

export async function countUnprovedEmails(
  trx: TransactionClientContract,
  address: string
): Promise<number> {
  await trx.rawQuery('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [
    `chat:unproved:${address}`,
  ])
  const account = await accountByEmail(address, { client: trx })
  const result = await trx.rawQuery(SUM_UNPROVED, [
    address,
    account !== null && !account.verified ? account.userId : NO_ACCOUNT,
  ])
  return result.rows[0].total as number
}
