import transmit from '@adonisjs/transmit/services/main'
import type { HttpContext } from '@adonisjs/core/http'
import { SESSION_KEYS } from '#controllers/support/session'
import { sellerSessionIdle } from '#modules/identity/queries'
import { SHOP_INBOX_CHANNEL, shopInboxFollowable } from '#modules/messaging/queries'
import { matchesLiveChannel } from '#modules/platform/live'

/*
 * Who may follow which live-update channel (ADR-0021 (proposed), docs/07 §4.5,
 * 01 FR-SHOP-015). Loaded by start/routes/live.ts, so the rules exist exactly
 * when the routes do. Every refusal is the library's empty 400: the answer
 * does not say whether the shop, the channel or the caller was the reason.
 *
 * Transmit lets a subscribe through for a channel that matches no rule below
 * (`verifyAccess` answers true when it finds none), so a rule table alone
 * leaves every other channel open. `knownLiveChannel` is the second half: the
 * subscribe route refuses a channel that is not exactly an instance of one of
 * these patterns, before Transmit sees it.
 */

type ChannelRule = {
  pattern: string
  authorise: (ctx: HttpContext, params: Record<string, string>) => Promise<boolean>
}

/*
 * `chat/shops/{shopId}`: a member who may reply to chats, in a shop whose
 * status lets members in (`shopInboxFollowable`), with a live seller session.
 * The caller must be signed in; the shop ID must be in the form the signals
 * are published under (PostgreSQL's lower-case text), since an upper-case
 * channel would be a subscription that never hears anything; and the seller
 * must not be idle (docs/07 §3.4), checked as `seller_context` checks it. It
 * only reads the session: a subscribe is the page's own call, not the
 * seller's action, and only user-initiated requests refresh `seller_seen_at`.
 */
async function authoriseShopInbox(ctx: HttpContext, params: Record<string, string>) {
  const user = ctx.auth.user
  if (!user) return false
  const shopId = params.shopId
  if (typeof shopId !== 'string' || shopId !== shopId.toLowerCase()) return false
  const idle = sellerSessionIdle({
    sellerSeenAt: ctx.session.get(SESSION_KEYS.sellerSeenAt),
    authenticatedAt: ctx.session.get(SESSION_KEYS.authenticatedAt),
  })
  if (idle) return false
  return shopInboxFollowable(user.id, shopId)
}

// The one table of channels that may be followed. A channel not matched by a pattern here is refused.
const CHANNEL_RULES: readonly ChannelRule[] = [
  { pattern: SHOP_INBOX_CHANNEL, authorise: authoriseShopInbox },
]

for (const rule of CHANNEL_RULES) transmit.authorize(rule.pattern, rule.authorise)

// Whether `channel` is exactly an instance of a pattern that has a rule (docs/07 §4.5, T-SHOP-013).
export function knownLiveChannel(channel: string): boolean {
  return CHANNEL_RULES.some((rule) => matchesLiveChannel(channel, rule.pattern))
}
