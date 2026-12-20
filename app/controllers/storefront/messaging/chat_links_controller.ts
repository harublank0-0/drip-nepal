import type { HttpContext } from '@adonisjs/core/http'
import { hmacKeys } from '#config/crypto'
import { appUrl } from '#config/storefront'
import {
  chatEmailsState,
  chatLinkTarget,
  verifyChatLink,
  verifyStopLink,
  type ChatEmailsState,
  type ChatLinkTarget,
} from '#modules/messaging/queries'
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
 *
 * The page of the stop link in either reply email, `/messages/emails/{token}` (docs/08 §3.1; 06
 * §13.8 "Stopping the emails"; 07 §3.8; T-NOT-008), is `emails`. It is for everyone, signed in as
 * anybody or as nobody, writes no row, sets no cookie and has the headers of the page above. The
 * one exception is an account that may not sign in (suspended or deactivated): its session ends
 * first and it is sent to `/login` with no part of the link (07 §3.3 row 1), and the same link
 * works at the next visit. It asks no chat switch, since stopping works while chat is off. Its props are `state`, `known` for a
 * token that verifies for a conversation or a shop that exists, else `not_open`, with `side`
 * (`customer` or `shop`), `shop_name` and `stopped`; `not_open` has none of them, so a link that is
 * none of ours learns nothing. For the shop's side the page names the shop and no chat or customer.
 */
type ChatLinkState = ChatLinkTarget['state'] | 'paused' | 'not_open'

function renderLink(ctx: HttpContext, state: ChatLinkState, shopName: string | null) {
  return ctx.inertia.render('storefront/chat_link', {
    state,
    shop_name: shopName,
    seo: { canonical: `${appUrl}/messages` },
  })
}

// What `emails` renders: what the token names, or nothing for a token that names none.
type ChatEmailsView = ChatEmailsState & { side: 'customer' | 'shop' }

function renderEmails(ctx: HttpContext, view: ChatEmailsView | null) {
  return ctx.inertia.render('storefront/chat_emails', {
    state: view ? 'known' : 'not_open',
    side: view ? view.side : null,
    shop_name: view ? view.shopName : null,
    stopped: view ? view.stopped : false,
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

  async emails(ctx: HttpContext) {
    ctx.response.header('Cache-Control', 'private, no-store')
    ctx.response.header('Referrer-Policy', 'no-referrer')
    const target = verifyStopLink(hmacKeys.chatLink.release(), String(ctx.params.token))
    if (!target) return renderEmails(ctx, null)
    const state = await chatEmailsState(target)
    if (!state) return renderEmails(ctx, null)
    return renderEmails(ctx, { side: target.side, ...state })
  }
}
