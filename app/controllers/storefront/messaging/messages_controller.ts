import type { HttpContext } from '@adonisjs/core/http'
import { DomainError } from '#exceptions/domain_error'
import { mediaPublicUrl } from '#config/storefront'
import { listRequest, pathWithoutRefused, type ListRequest } from '#controllers/support/cursor'
import { myConversations } from '#modules/messaging/queries'
import { chatEnabled } from '#modules/platform/settings'
import { customerConversationJson } from '#transformers/messaging/customer_conversation_json'

/*
 * The customer's Messages page (docs/08 §2.4 `/messages`, §3.1 "Chat"; docs/09 §3.9; 02 J-21 step
 * 8; chat part C2), behind `auth` (start/routes/account.ts): a signed-out visit is sent to `/login`
 * with the page as `return_to` (docs/09 §5.4), whatever the chat switch says, since `auth` runs
 * first. It renders in the browser in the account layout with encrypted history
 * (config/inertia.ts, docs/07 §3.11), and holds personal data, so it is never stored
 * (`private, no-store`).
 *
 * - `index`: with `chat_enabled` off the page is the 404 page, exactly as an unknown page is
 *   (`chatEnabled`, the pages' own cache of the switch, the one the shared `chat` prop shows, so
 *   the page and the header never disagree); the list and the chat window's writes need it on,
 *   while `listMyConversations` itself still answers (06 §13.8). Otherwise one cursor page of
 *   `listMyConversations` (`conversations`, each `customerConversationJson`, newest message first,
 *   20 a page) and the cursor of the next page (`next_cursor`, null on the last), with the
 *   operation's own parameters (`cursor`, `limit`; 06 §6.3), its sort and its filters, so a cursor
 *   of one works on the other. A parameter the list refuses, `shop_slug` included, which the page
 *   does not take, is dropped by a redirect to the same page without it (08 §7.2). The query has
 *   the caller's account in itself (`whereCustomer`, 07 §4.6, T-SEC-006), so no other
 *   customer's conversation, shop or cursor reaches the props, and a guest's chat is not listed
 *   here: the page needs a signed-in user.
 */
export default class MessagesController {
  async index(ctx: HttpContext) {
    ctx.response.header('Cache-Control', 'private, no-store')
    if (!(await chatEnabled())) throw new DomainError('NOT_FOUND')

    let list: ListRequest
    try {
      list = listRequest(ctx, {
        sort: 'last_message_desc',
        keyKind: 'timestamp',
        parameters: [],
        filters: {},
        defaultLimit: 20,
      })
    } catch (error) {
      const path = pathWithoutRefused(ctx, error)
      if (path === null) throw error
      return ctx.response.redirect().toPath(path)
    }
    const userId = ctx.auth.getUserOrFail().id
    const page = await myConversations({
      customer: { kind: 'user', userId },
      limit: list.limit,
      seek: list.seek,
    })
    const reader = { side: 'customer', userId } as const
    return ctx.inertia.render('account/messages', {
      conversations: page.items.map((row) => customerConversationJson(row, reader, mediaPublicUrl)),
      next_cursor: list.meta(page.last).next_cursor,
    })
  }
}
