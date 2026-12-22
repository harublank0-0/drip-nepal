import { DomainError } from '#exceptions/domain_error'
import { InvariantViolation } from '#exceptions/programming_errors'
import { recordAudit } from '#modules/audit/actions/record_audit'
import { setShopEmailsStopped } from '#modules/messaging/internal/email_stops'
import type { Actor } from '#modules/platform/actor'
import { withTx } from '#modules/platform/tx'

/*
 * `setShopChatEmails` (docs/06 §13.8 "Stopping the emails", "From inside chat"; 04a §14.9, §15.3;
 * chat part C6, proposed): a member stops all chat emails of the shop, or starts them again. It is
 * the state that the link in the shop's email sets (`setChatEmails`). The controller has checked
 * the permission and the gate, then the chat switch, the query and the body. `shopId` is the seller
 * context's, never from input, so only that shop's row changes (T-SEC-001).
 *
 * In one transaction the state is set and, only when it changed, one `shop.chat_emails_set` audit
 * row names the member, with `{ stopped }` and nothing personal. A repeat writes none, and neither
 * does a first call that asks for the emails to go. No signal and no email.
 */
export type SetShopChatEmailsCommand = { shopId: string; stopped: boolean }

export async function setShopChatEmails(
  command: SetShopChatEmailsCommand,
  context: { actor: Actor }
): Promise<{ stopped: boolean }> {
  const { shopId, stopped } = command
  const { actor } = context
  if (!actor.userId) throw new InvariantViolation('setShopChatEmails needs the acting user')

  await withTx(async (trx) => {
    const { found, changed } = await setShopEmailsStopped(trx, shopId, stopped)
    // `seller_context` has just found the shop, and shops are never deleted while members remain.
    if (!found) throw new DomainError('NOT_FOUND')
    if (!changed) return
    await recordAudit(trx, {
      actorType: actor.type,
      actorUserId: actor.userId,
      actorRole: actor.role,
      action: 'shop.chat_emails_set',
      subjectType: 'shop',
      subjectId: shopId,
      shopId,
      requestId: actor.requestId,
      ipHash: actor.ipHash ?? null,
      changes: { stopped },
    })
  })
  return { stopped }
}
