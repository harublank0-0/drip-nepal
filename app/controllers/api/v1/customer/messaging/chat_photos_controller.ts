import type { HttpContext } from '@adonisjs/core/http'
import { DomainError } from '#exceptions/domain_error'
import { InvariantViolation } from '#exceptions/programming_errors'
import {
  admitChatCaller,
  chatCustomerOf,
  renewChatCookie,
} from '#controllers/support/chat_customer'
import { sendChatPhoto } from '#controllers/support/chat_photo_http'
import { closedQuery } from '#controllers/support/cursor'
import { completeChatPhoto } from '#modules/messaging/actions/complete_chat_photo'
import { createChatPhoto } from '#modules/messaging/actions/create_chat_photo'
import { viewChatPhoto } from '#modules/messaging/actions/view_chat_photo'
import { chatPhotoState, chatTokenHash } from '#modules/messaging/queries'
import { assertChatOpen } from '#modules/platform/settings'
import {
  chatPhotoStateJson,
  chatPhotoUploadJson,
} from '#transformers/messaging/chat_photo_upload_json'
import {
  CREATE_CHAT_PHOTO_MEMBERS,
  createChatPhotoValidator,
} from '#validators/messaging/chat_photo_validators'
import { assertKnownMembers } from '#validators/support/strict_keys'

/*
 * The customer's side of a chat photo's upload (docs/06 §13.8 "Photos"; openapi `createChatPhoto`,
 * `getChatPhoto`, `completeChatPhoto`; 01 AC-FR-SHOP-015-3; chat part C5, proposed), in the route
 * group of the other chat operations, without `auth`, so a guest uses the same paths. The caller is
 * a `ChatCustomer` as for `sendMessage`: the signed-in user, whatever cookie the browser holds, or
 * the guest browser that the `dn_chat` cookie names; with neither, 401 `UNAUTHENTICATED`. A signed-in
 * user takes a point of `api_user` from the API limits middleware, a guest one of `chat_guest` or
 * `chat_guest_ip` first thing here (429). The order of checks on a write is 06 §13.8's: the caller
 * and its limit, the 401, the chat switch (503 "Chat is paused.", read uncached), the query string
 * (400) and the body (422), and then the action's: the conversation in the caller's scope (404),
 * the shop `active` (403), `chat_photo` and `chat_photo_guest` (429), the signature (503). A refused
 * call writes nothing, and no operation here sends a signal or writes an audit row.
 *
 * An upload takes no chat over (ruling P5): `started_visitor_id` and every taking-over rule stay as
 * they are, since the send that names the photo does that. A guest's write that succeeds renews
 * the `dn_chat` cookie and moves the browser's `last_seen_at`, at most once a day
 * (`renewChatCookie`); a refused one and the state read renew nothing.
 *
 * - `createChatPhoto`: `{ mime, bytes }`; 201 with the presigned PUT, and `Location` naming the
 *   photo as `getChatPhoto` reads it (ruling P6). Not ⚷: a repeat starts another upload.
 * - `getChatPhoto`: 200 with how far the upload is, while the worker checks the file. It checks
 *   neither the chat switch nor the shop's status, so both are answered while chat is paused or
 *   the shop is suspended. Any query parameter is 400.
 * - `completeChatPhoto`: no body or `{}`; 202 `processing`, or 200 `rejected` with the reason when
 *   the file is refused at once. The switch is asked before the photo is looked up (ruling P7), and
 *   the shop's status is not asked at all.
 *
 * Another conversation's photo, the other side's, one of a chat that the caller does not reach, a
 * product image's ID and an unknown one answer the same 404 on the finish and the state read
 * (T-SEC-006, T-SEC-046).
 *
 * - `viewChatPhoto` (T-SEC-049, T-API-014): the picture of a sent photo, `thumb` or `full`, as
 *   `image/webp`, or 304 for a browser that holds it. Each request, whatever the browser has cached,
 *   is checked in this order: the caller's limit, where a signed-in user's point of `chat_photo_view`
 *   was taken by the API limits middleware and a guest's is taken here (`admitChatCaller`), in
 *   place of `chat_guest` and `api_user`, and a browser that is not known takes `chat_guest_ip`
 *   (429); the 401 for neither a user nor a known browser, with no `dn_chat` cookie set; the query
 *   string (400); then the action's, the photo and its conversation in one statement (404),
 *   `If-None-Match` (304) and the read of the copy (404 when it is gone, 503 when the store does not
 *   answer). It asks neither the chat switch nor the shop's status, writes nothing, and sets, renews
 *   or clears no `dn_chat` cookie.
 */
export default class ChatPhotosController {
  // createChatPhoto
  async createChatPhoto(ctx: HttpContext) {
    const caller = await admitChatCaller(ctx)
    const customer = chatCustomerOf(caller)
    await assertChatOpen()
    closedQuery(ctx, [])
    assertKnownMembers(ctx.request.body(), CREATE_CHAT_PHOTO_MEMBERS)
    const input = await ctx.request.validateUsing(createChatPhotoValidator)

    // A known guest browser holds a well-formed token: it is how `admitChatCaller` found the browser.
    const tokenHash = customer.kind === 'guest' ? chatTokenHash(caller.token) : null
    if (customer.kind === 'guest' && !tokenHash) {
      throw new InvariantViolation('the chat token of a known guest browser is malformed')
    }
    const conversationId: string = ctx.params.conversationId
    const result = await createChatPhoto({
      scope: { customer },
      conversationId,
      mime: input.mime,
      bytes: input.bytes,
      uploadedBy: customer.kind === 'user' ? customer.userId : null,
      guestTokenHash: tokenHash,
      requestId: ctx.request.id() ?? null,
    })
    await renewChatCookie(ctx, caller)
    ctx.response.header(
      'Location',
      `/api/v1/conversations/${conversationId}/photos/${result.asset.id}`
    )
    return ctx.response.status(201).send({ data: chatPhotoUploadJson(result) })
  }

  // getChatPhoto
  async getChatPhoto(ctx: HttpContext) {
    const customer = chatCustomerOf(await admitChatCaller(ctx))
    closedQuery(ctx, [])
    const state = await chatPhotoState({ customer }, ctx.params.conversationId, ctx.params.photoId)
    if (!state) throw new DomainError('NOT_FOUND')
    return { data: chatPhotoStateJson(state) }
  }

  // completeChatPhoto
  async completeChatPhoto(ctx: HttpContext) {
    const caller = await admitChatCaller(ctx)
    const customer = chatCustomerOf(caller)
    await assertChatOpen()
    closedQuery(ctx, [])
    assertKnownMembers(ctx.request.body(), [])

    const state = await completeChatPhoto({
      scope: { customer },
      conversationId: ctx.params.conversationId,
      photoId: ctx.params.photoId,
      requestId: ctx.request.id() ?? null,
    })
    await renewChatCookie(ctx, caller)
    return ctx.response.status(state.status === 'processing' ? 202 : 200).send({
      data: chatPhotoStateJson(state),
    })
  }

  // viewChatPhoto
  async viewChatPhoto(ctx: HttpContext) {
    const customer = chatCustomerOf(await admitChatCaller(ctx, 'chat_photo_view'))
    closedQuery(ctx, [])
    const view = await viewChatPhoto({
      scope: { customer },
      conversationId: ctx.params.conversationId,
      photoId: ctx.params.photoId,
      size: ctx.params.size,
      ifNoneMatch: ctx.request.header('if-none-match') ?? null,
      requestId: ctx.request.id() ?? null,
    })
    sendChatPhoto(ctx, view)
  }
}
