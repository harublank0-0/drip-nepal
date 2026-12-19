import transmit from '@adonisjs/transmit/services/main'
import logger from '@adonisjs/core/services/logger'
import type { HttpContext } from '@adonisjs/core/http'
import { chatCustomer } from '#controllers/support/chat_customer'
import { SESSION_KEYS } from '#controllers/support/session'
import { sellerSessionIdle } from '#modules/identity/queries'
import {
  CONVERSATION_CHANNEL,
  SHOP_INBOX_CHANNEL,
  conversationFollowable,
  shopInboxFollowable,
} from '#modules/messaging/queries'
import {
  assertLiveChannelPattern,
  assertLiveChannelPatternsDisjoint,
  matchesLiveChannel,
} from '#modules/platform/live'
import { errorLogFields } from '#modules/platform/log_fields'

/*
 * Who may follow which live-update channel (ADR-0021, docs/07 §4.5, §4.8,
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

export type ChannelRule = {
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

/*
 * `chat/conversations/{conversationId}`: the conversation's own customer and nobody else (docs/07
 * §4.8 "The conversation channel", T-SHOP-018): the signed-in user, whatever cookie the browser
 * holds, or with no signed-in user the guest browser that the `dn_chat` cookie names
 * (`chatCustomer`, which reads nothing for a user or for a cookie that is not well-formed). The ID
 * must be in lower case, as for the shop inbox, and is checked first, so a channel that cannot name
 * a conversation reads nothing. `conversationFollowable` then reads the conversation with
 * `whereCustomer` in the query, so another customer, another guest, an unknown ID, and a shop
 * member, the shop's owner included, are refused alike (the members follow the shop's channel
 * instead, and a guest never follows it). No seller session is read, since the caller follows as a
 * customer.
 */
async function authoriseConversation(ctx: HttpContext, params: Record<string, string>) {
  const conversationId = params.conversationId
  if (typeof conversationId !== 'string' || conversationId !== conversationId.toLowerCase()) {
    return false
  }
  const customer = await chatCustomer(ctx)
  if (!customer) return false
  return conversationFollowable(customer, conversationId)
}

// The one table of channels that may be followed. A channel not matched by a pattern here is refused.
export const LIVE_CHANNEL_RULES: readonly ChannelRule[] = [
  { pattern: SHOP_INBOX_CHANNEL, authorise: authoriseShopInbox },
  { pattern: CONVERSATION_CHANNEL, authorise: authoriseConversation },
]

/*
 * Transmit answers an exception inside an authoriser with the same empty 400 it
 * gives a refusal, and logs nothing, so a rule that breaks (a database that
 * cannot be reached) would look like every caller being refused. The wrapper
 * logs one line at `error` and refuses: the event, the rule's pattern (never
 * the channel, which holds an ID), the error's class and, for a database
 * error, its SQLSTATE; never a value, a user ID or a message, which can quote
 * one (`errorLogFields`, which `settingCache` in `platform/settings.ts` uses
 * for the same two fields).
 */
function guarded(rule: ChannelRule): ChannelRule['authorise'] {
  return async (ctx, params) => {
    try {
      return await rule.authorise(ctx, params)
    } catch (error) {
      logger.error(
        { event: 'live.authorise_failed', pattern: rule.pattern, ...errorLogFields(error) },
        'a live channel rule failed, the subscribe is refused'
      )
      return false
    }
  }
}

/*
 * Registers every rule of `rules` with the library, after checking the whole
 * table. Transmit guards a channel with one rule, the one its matcher finds
 * first, so two patterns that could match a common channel would leave the
 * choice of rule to the matcher's order; and a pattern `matchesLiveChannel`
 * cannot read (`*`, `?`, a `.` suffix, an empty segment, a leading or a
 * trailing slash) would let the library tie channels to a rule that the
 * application's own check never accepts. Either is a bug of the table, so each
 * pattern is checked (`assertLiveChannelPattern`) and then the table as a whole
 * (`assertLiveChannelPatternsDisjoint`) before the first rule is registered: a
 * table that fails registers none, and the error names the pattern, or both
 * patterns. The file calls it with `LIVE_CHANNEL_RULES` when it loads, so the
 * boot stops on a bad table; the test of T-SHOP-018 reads `LIVE_CHANNEL_RULES`
 * itself, so the table in use is checked whatever the load does.
 */
export function registerLiveChannelRules(rules: readonly ChannelRule[]): void {
  const patterns = rules.map((rule) => rule.pattern)
  for (const pattern of patterns) assertLiveChannelPattern(pattern)
  assertLiveChannelPatternsDisjoint(patterns)
  for (const rule of rules) transmit.authorize(rule.pattern, guarded(rule))
}

registerLiveChannelRules(LIVE_CHANNEL_RULES)

// Whether `channel` is exactly an instance of a pattern that has a rule (docs/07 §4.5, T-SHOP-013).
export function knownLiveChannel(channel: string): boolean {
  return LIVE_CHANNEL_RULES.some((rule) => matchesLiveChannel(channel, rule.pattern))
}
