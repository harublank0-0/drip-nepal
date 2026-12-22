import encryption from '@adonisjs/core/services/encryption'
import { hmacKeys } from '#config/crypto'
import { InvariantViolation } from '#exceptions/programming_errors'
import {
  CHAT_CODE_LIFETIME_SECONDS,
  chatCodeHash,
  newChatCode,
} from '#modules/messaging/domain/chat_code'
import { lockKnownVisitor, makeVisitorRow } from '#modules/messaging/internal/chat_visitor'
import { sendJob } from '#modules/platform/jobs'
import { clientNetwork, rateLimitKey, rateLimiter } from '#modules/platform/rate_limits'
import { chatCodesPerNetworkHour } from '#modules/platform/settings'
import { withTx } from '#modules/platform/tx'

/*
 * `requestChatCode` (docs/06 §13.8 "Email codes"; 07 §3.8 "Chat's email code"; 04a §14.7; 02
 * J-22; chat part C3): a guest asks for a 6-digit code by email, to open in this browser the
 * chats under that address. Not ⚷ (06 §7.7): a repeat sends a new code. The controller has
 * checked the caller, the chat switch and the body. Every caller gets the same answer, whether or
 * not chats exist for the address: nothing about the address is looked up here, and the decision
 * to send is the job's (`chat_code.issued`).
 *
 * 1. The three limits, taken in this order on every valid request, before anything is read and
 *    outside the transaction (06 §9.1; the limiter's store takes a connection of its own, which a
 *    call inside the transaction would wait for while holding one, ruling R12): `chat_code_ip`
 *    (per client network, the setting `chat_codes_per_network_hour` an hour, 10 by default; chat
 *    part C6), `chat_code_email` (3 an hour per address) and
 *    `chat_code_email_day` (10 in 24 hours per address). A request that an earlier limit refuses
 *    takes no point of the later ones, and no point is ever given back, so a 429 says nothing
 *    about chats either (the password reset's pattern).
 * 2. One transaction. The browser's row is found or made as a first start makes it (a `new_guest`
 *    inserts it by the token's hash, `ON CONFLICT (token_hash) DO NOTHING`) and locked `FOR NO
 *    KEY UPDATE`, so two requests of one browser run one after the other and the later code is
 *    the one that works; a row that is gone is 401, with nothing written. The earlier live code of
 *    this browser is ended (`consumed_at`), and never another browser's: a stranger who asks for
 *    somebody's address must not end the code its owner is typing (the unique index
 *    `chat_email_codes_live_key`). A new code is stored as an HMAC under `HMAC_KEY_CHAT_CODE`, for
 *    10 minutes, and the same transaction sends `notifications.dispatch` the event
 *    `chat_code.issued`, which carries the row's ID and the code encrypted for the purpose
 *    `email_token:chat_code`, with the code's own lifetime, never the code or the address in clear
 *    (07 §3.8 rule 1), so the job exists only if the code does.
 *
 * Nothing is logged: neither the code nor the address leaves this function.
 */

// A browser with a row, or one that holds a well-formed token that no row holds yet.
export type CodeBrowser =
  | { kind: 'guest'; visitorId: string }
  | { kind: 'new_guest'; tokenHash: Buffer }

export type RequestChatCodeCommand = {
  browser: CodeBrowser
  // Normalised by the validator (trimmed, lower-cased).
  email: string
  // `request.ip()`, which honours trusted proxies only.
  ip: string
  requestId: string | null
}

export async function requestChatCode(command: RequestChatCodeCommand): Promise<void> {
  const networkRequests = await chatCodesPerNetworkHour()
  await rateLimiter('chat_code_ip', { requests: networkRequests }).consume(
    rateLimitKey('chat_code_ip', clientNetwork(command.ip))
  )
  await rateLimiter('chat_code_email').consume(rateLimitKey('chat_code_email', command.email))
  await rateLimiter('chat_code_email_day').consume(
    rateLimitKey('chat_code_email_day', command.email)
  )

  await withTx(async (trx) => {
    const { browser } = command
    if (browser.kind === 'new_guest') await makeVisitorRow(trx, browser.tokenHash)
    const visitor = await lockKnownVisitor(
      trx,
      browser.kind === 'new_guest' ? { tokenHash: browser.tokenHash } : { id: browser.visitorId },
      'no_key_update'
    )

    await trx.rawQuery(
      `UPDATE chat_email_codes SET consumed_at = now()
        WHERE visitor_id = ? AND consumed_at IS NULL`,
      [visitor.id]
    )
    const code = newChatCode()
    const inserted = await trx.rawQuery(
      `INSERT INTO chat_email_codes (visitor_id, email, code_hash, expires_at)
       VALUES (?, ?, ?, now() + make_interval(secs => ?))
       RETURNING id`,
      [
        visitor.id,
        command.email,
        chatCodeHash(hmacKeys.chatCode.release(), code),
        CHAT_CODE_LIFETIME_SECONDS,
      ]
    )
    const row: { id: string } = inserted.rows[0]

    const tokenEnc = encryption.encrypt(code, {
      expiresIn: `${CHAT_CODE_LIFETIME_SECONDS}s`,
      purpose: 'email_token:chat_code',
    })
    const jobId = await sendJob(trx, 'notifications.dispatch', {
      event: 'chat_code.issued',
      chat_email_code_id: row.id,
      token_enc: tokenEnc,
      request_id: command.requestId,
      causation_id: null,
    })
    // A standard queue never refuses a send; a null id would mean the email is lost.
    if (!jobId) throw new InvariantViolation('notifications.dispatch refused the chat code job')
  })
}
