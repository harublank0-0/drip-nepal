import type { HttpContext } from '@adonisjs/core/http'
import { hmacKeys } from '#config/crypto'
import { appUrl } from '#config/storefront'
import { chatLinkTarget, verifyChatLink, type ChatLinkTarget } from '#modules/messaging/queries'
import { chatEnabled } from '#modules/platform/settings'

/*
 * The page of the link in an email about an answer, `/messages/open/{token}` (docs/08 §2.2, §3.1
 * "The pages of chat's emails"; 07 §3.8 "Chat's emailed links"; 02 J-21, J-22; chat part C4), for
 * everyone, server-rendered in the storefront layout. Mail scanners and link previews open links
 * too, so the page only says what its button would do: it writes no row, sets no chat cookie and
 * counts as no use of the link. The press is `openChatLink` (06 §13.8).
 *
 * `state`, in this order: `not_open` for a link that does not verify or has expired, which is
 * answered before anything is read, and for a chat that is gone; `paused` while chat is off
 * (`chatEnabled`, the pages' cache of the switch); then what the chat is to this reader
 * (`chatLinkTarget`): `ready`, `sign_in` or `other_account`. `shop_name` is the shop's, or null for
 * `not_open`, so a link that is none of ours learns nothing.
 *
 * The address holds the token, so every answer is `private, no-store` and sends no referrer (07 TM-14,
 * §7.3), as the other token pages do; `/messages` gives it `noindex` and encrypted history. No prop
 * holds the token (the page reads it from its own address), and the canonical URL is `/messages`.
 */
type ChatLinkState = ChatLinkTarget['state'] | 'paused' | 'not_open'

function renderLink(ctx: HttpContext, state: ChatLinkState, shopName: string | null) {
  return ctx.inertia.render('storefront/chat_link', {
    state,
    shop_name: shopName,
    seo: { canonical: `${appUrl}/messages` },
  })
}

export default class ChatLinksController {
  async open(ctx: HttpContext) {
    ctx.response.header('Cache-Control', 'private, no-store')
    ctx.response.header('Referrer-Policy', 'no-referrer')
    const link = verifyChatLink(hmacKeys.chatLink.release(), String(ctx.params.token), new Date())
    if (!link) return renderLink(ctx, 'not_open', null)
    const target = await chatLinkTarget(link.conversationId, ctx.auth.user?.id ?? null)
    if (!target) return renderLink(ctx, 'not_open', null)
    const state = (await chatEnabled()) ? target.state : 'paused'
    return renderLink(ctx, state, target.shopName)
  }
}
