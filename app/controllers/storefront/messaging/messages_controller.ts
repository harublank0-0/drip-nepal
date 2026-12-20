import type { HttpContext } from '@adonisjs/core/http'
import { DomainError } from '#exceptions/domain_error'
import { appUrl, mediaPublicUrl } from '#config/storefront'
import { chatCardReader, chatCustomer } from '#controllers/support/chat_customer'
import { listRequest, pathWithoutRefused, type ListRequest } from '#controllers/support/cursor'
import { customerChatSummary, myConversations } from '#modules/messaging/queries'
import { chatEnabled } from '#modules/platform/settings'
import { customerConversationJson } from '#transformers/messaging/customer_conversation_json'

/*
 * The Messages page, `/messages` (docs/08 §2.2, §2.4, §3.1 "Chat"; docs/09 §3.9; 02 J-21 step 8,
 * J-22 step 8; chat parts C2 and C3), one route with two pages. It has no `auth` (start/routes/
 * account.ts), so a visitor without an account gets a page too; the chat switch comes first for
 * everyone, so with `chat_enabled` off it is the 404 page, exactly as an unknown page is. Every
 * answer is `private, no-store` and holds personal data, so it is never stored.
 *
 * - A signed-in customer gets `account/messages`, rendered in the browser in the account layout
 *   with encrypted history (config/inertia.ts, docs/07 §3.11): one cursor page of
 *   `listMyConversations` (`conversations`, each `customerConversationJson`, newest message first,
 *   20 a page) and the cursor of the next page (`next_cursor`, null on the last), with the
 *   operation's own parameters (`cursor`, `limit`; 06 §6.3), its sort and its filters, so a cursor
 *   of one works on the other. The query has the caller's account in itself (`whereCustomer`,
 *   07 §4.6, T-SEC-006), whatever `dn_chat` cookie the browser holds, so no guest chat is listed.
 * - Anyone else gets `storefront/messages`, rendered on the server in the storefront layout, also
 *   with encrypted history: the same two props, made the same way for the guest browser that the
 *   `dn_chat` cookie names (`chatCustomer`, its verified email's chats included), and `can_close`,
 *   whether this browser has something to close (a conversation it reaches, or a verified email),
 *   so a browser with a verified email and no chat can still close it. A browser with no
 *   well-formed cookie, or one that no row holds, gets an empty list and reads nothing more. The
 *   page never sets the cookie: only the chat window's first call does (07 §3.2 "The chat
 *   cookie"). `seo` is the canonical link that every storefront page carries; the page is
 *   `noindex` by the header and the tag.
 * - A parameter the list refuses, `shop_slug` included, which the pages do not take, is dropped by
 *   a redirect to the same page without it (08 §7.2). With `chat_enabled` off the 404 page is
 *   `chatEnabled`, the pages' own cache of the switch, the one the shared `chat` prop shows, so
 *   the page and the header never disagree; the list and the chat window's writes need it on,
 *   while `listMyConversations` itself still answers (06 §13.8).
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

    const user = ctx.auth.user
    if (user) {
      const page = await myConversations({
        customer: { kind: 'user', userId: user.id },
        limit: list.limit,
        seek: list.seek,
      })
      const reader = { side: 'customer', userId: user.id } as const
      return ctx.inertia.render('account/messages', {
        conversations: page.items.map((row) =>
          customerConversationJson(row, reader, mediaPublicUrl)
        ),
        next_cursor: list.meta(page.last).next_cursor,
      })
    }

    // No user: the guest browser the cookie names, or nobody, which is an empty page and no read.
    const found = await chatCustomer(ctx)
    const guest = found?.kind === 'guest' ? found : null
    const seo = { canonical: `${appUrl}/messages` }
    if (guest === null) {
      return ctx.inertia.render('storefront/messages', {
        conversations: [],
        next_cursor: null,
        can_close: false,
        seo,
      })
    }
    const page = await myConversations({ customer: guest, limit: list.limit, seek: list.seek })
    const reader = chatCardReader(ctx, guest)
    // A verified email or a conversation is something to close; the count is asked only when the page does not say.
    let canClose = guest.verifiedEmail !== null || page.items.length > 0
    if (!canClose) {
      const summary = await customerChatSummary(guest)
      canClose = summary.total > 0
    }
    return ctx.inertia.render('storefront/messages', {
      conversations: page.items.map((row) => customerConversationJson(row, reader, mediaPublicUrl)),
      next_cursor: list.meta(page.last).next_cursor,
      can_close: canClose,
      seo,
    })
  }
}
