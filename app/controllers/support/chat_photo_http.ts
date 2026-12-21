import type { HttpContext } from '@adonisjs/core/http'
import type { ChatPhotoView } from '#modules/messaging/actions/view_chat_photo'

/*
 * What `viewChatPhoto` and `viewShopChatPhoto` answer when they open a photo (docs/06 §3.8, §13.8
 * "What an opened photo carries"; 03 §12.5; 09 §4.3; chat part C5, proposed). The two controllers
 * call this and nothing else sets a `Cache-Control` under `/api/v1`: it is the one place where the
 * `private, no-store` that the security headers middleware gives every API answer is replaced, so
 * the exception is written once (T-API-014).
 *
 * - 200 and 304 carry `Cache-Control: private, no-cache` and the picture's `ETag`. The browser may
 *   keep the picture and must ask before it shows it again, so a thread opened again costs the
 *   check of who asks and an empty 304, and a browser that has lost the chat gets a 401 or a 404
 *   in place of the saved copy.
 * - 200 has `Content-Type: image/webp`, `Content-Length` and `Content-Disposition: inline`, and no
 *   file name, since none is stored. `nosniff` comes from the security headers middleware.
 * - 304 has no body and none of the content headers.
 *
 * A refusal is thrown before this runs, so it keeps what the exception handler sets and is never
 * a 304. It renews no chat cookie: that is a write's step (`renewChatCookie`), and a view is a
 * read. `send` is told not to make an `ETag` of its own, which would turn a request that holds it
 * into a 304 before the tag of this answer is compared.
 */
export function sendChatPhoto(ctx: HttpContext, view: ChatPhotoView) {
  const { response } = ctx
  response.header('Cache-Control', 'private, no-cache')
  response.header('ETag', view.etag)
  if (view.kind === 'not_modified') {
    response.status(304).send(null, false)
    return
  }
  response.header('Content-Type', 'image/webp')
  response.header('Content-Disposition', 'inline')
  response.header('Content-Length', String(view.bytes.length))
  response.status(200).send(view.bytes, false)
}
