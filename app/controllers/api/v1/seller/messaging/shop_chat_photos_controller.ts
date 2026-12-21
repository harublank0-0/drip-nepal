import type { HttpContext } from '@adonisjs/core/http'
import { DomainError } from '#exceptions/domain_error'
import { sendChatPhoto } from '#controllers/support/chat_photo_http'
import { closedQuery } from '#controllers/support/cursor'
import { completeChatPhoto } from '#modules/messaging/actions/complete_chat_photo'
import { createChatPhoto } from '#modules/messaging/actions/create_chat_photo'
import { viewChatPhoto } from '#modules/messaging/actions/view_chat_photo'
import { chatPhotoState } from '#modules/messaging/queries'
import { assertChatOpen } from '#modules/platform/settings'
import { assertShopGate, assertShopPermission } from '#modules/shops/permissions'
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
 * The shop's side of a chat photo's upload (docs/06 §13.8 "Photos"; 07 §4.4, §4.5; openapi
 * `createShopChatPhoto`, `getShopChatPhoto`, `completeShopChatPhoto`; chat part C5, proposed), as the
 * customer's three do it for the customer's side. Routes in start/routes/api_v1/seller.ts, named by
 * their operationIds, behind `auth` and `seller_context`, which answers another shop's slug, or a
 * caller who is not the shop's owner or an active member, with the 404 of an unknown one
 * (T-SEC-001). Each of the three upload operations takes a point of `api_user` (06 §9.1). Every
 * one checks `shop.messages.reply` first (403 `FORBIDDEN` for a `catalog_editor` and a `viewer`), then its status gate:
 * `messages_reply` on the two writes, `active` only (403 `SHOP_NOT_ACTIVE`), and `messages_view` on
 * the state read, so a `suspended` shop still reads where an upload is. On a write the chat switch
 * comes next, read uncached (503 `PROVIDER_UNAVAILABLE`, "Chat is paused."; for the finish before
 * the photo is looked up, ruling P7), then the query string (400) and the body (422); then the
 * action's: the conversation in the shop's scope (404), and `chat_photo` for the shop's side of it
 * (429), which no `media_upload` point is taken for. A refused call writes nothing. No answer names
 * the member, who is stored as the uploader.
 *
 * - `createShopChatPhoto`: `{ mime, bytes }`; 201 with the presigned PUT, and `Location` naming
 *   the photo as `getShopChatPhoto` reads it (ruling P6).
 * - `getShopChatPhoto`: 200 with how far the upload is; no switch is asked.
 * - `completeShopChatPhoto`: no body or `{}`; 202 `processing`, or 200 `rejected` with the reason.
 *
 * The photo is found in one of the shop's conversations (`shop_id` of the seller context, never
 * input) and on the shop's side: another shop's conversation, the customer's photo, a product image's
 * ID and an unknown one answer the same 404 (T-SEC-001).
 *
 * - `viewShopChatPhoto` (T-SEC-049, T-API-014): the picture of a sent photo of either side, `thumb`
 *   or `full`, as `image/webp`, or 304 for a browser that holds it. The member's point of
 *   `chat_photo_view` is taken by the API limits middleware before anything else (no `api_user`),
 *   then `auth` and `seller_context` answer the 401 and the resolution, and here `shop.messages.reply`
 *   (403 `FORBIDDEN` for a `catalog_editor` and a `viewer`, before any lookup) and the gate
 *   `messages_view` (a `suspended` shop still shows its photos, a `closed` one is 403
 *   `SHOP_NOT_ACTIVE`) come first, then the query string (400) and the action's: the photo in one of
 *   the shop's conversations, held by a message, of either side (404), `If-None-Match` (304) and the
 *   read of the copy. It asks no chat switch, writes nothing, and never refreshes `seller_seen_at`:
 *   a read of the API is no user-initiated request (07 §3.4).
 */
export default class ShopChatPhotosController {
  // createShopChatPhoto
  async createShopChatPhoto(ctx: HttpContext) {
    assertShopPermission(ctx.shop, 'shop.messages.reply')
    assertShopGate(ctx.shop, 'messages_reply')
    await assertChatOpen()
    closedQuery(ctx, [])
    assertKnownMembers(ctx.request.body(), CREATE_CHAT_PHOTO_MEMBERS)
    const input = await ctx.request.validateUsing(createChatPhotoValidator)

    const conversationId: string = ctx.params.conversationId
    const result = await createChatPhoto({
      scope: { shopId: ctx.shop.id },
      conversationId,
      mime: input.mime,
      bytes: input.bytes,
      uploadedBy: ctx.auth.getUserOrFail().id,
      guestTokenHash: null,
      requestId: ctx.request.id() ?? null,
    })
    ctx.response.header(
      'Location',
      `/api/v1/seller/shops/${ctx.shop.slug}/conversations/${conversationId}/photos/${result.asset.id}`
    )
    return ctx.response.status(201).send({ data: chatPhotoUploadJson(result) })
  }

  // getShopChatPhoto
  async getShopChatPhoto(ctx: HttpContext) {
    assertShopPermission(ctx.shop, 'shop.messages.reply')
    assertShopGate(ctx.shop, 'messages_view')
    closedQuery(ctx, [])
    const state = await chatPhotoState(
      { shopId: ctx.shop.id },
      ctx.params.conversationId,
      ctx.params.photoId
    )
    if (!state) throw new DomainError('NOT_FOUND')
    return { data: chatPhotoStateJson(state) }
  }

  // completeShopChatPhoto
  async completeShopChatPhoto(ctx: HttpContext) {
    assertShopPermission(ctx.shop, 'shop.messages.reply')
    assertShopGate(ctx.shop, 'messages_reply')
    await assertChatOpen()
    closedQuery(ctx, [])
    assertKnownMembers(ctx.request.body(), [])

    const state = await completeChatPhoto({
      scope: { shopId: ctx.shop.id },
      conversationId: ctx.params.conversationId,
      photoId: ctx.params.photoId,
      requestId: ctx.request.id() ?? null,
    })
    return ctx.response.status(state.status === 'processing' ? 202 : 200).send({
      data: chatPhotoStateJson(state),
    })
  }

  // viewShopChatPhoto
  async viewShopChatPhoto(ctx: HttpContext) {
    assertShopPermission(ctx.shop, 'shop.messages.reply')
    assertShopGate(ctx.shop, 'messages_view')
    closedQuery(ctx, [])
    const view = await viewChatPhoto({
      scope: { shopId: ctx.shop.id },
      conversationId: ctx.params.conversationId,
      photoId: ctx.params.photoId,
      size: ctx.params.size,
      ifNoneMatch: ctx.request.header('if-none-match') ?? null,
      requestId: ctx.request.id() ?? null,
    })
    sendChatPhoto(ctx, view)
  }
}
