import type { AddedComment } from '#modules/orders/actions/add_shop_order_comment'
import type { ShopOrderComment } from '#modules/orders/queries'

/*
 * `ShopOrderCommentTransformer` (06 §3.6; 07 §5.2, §5.5; vendor workspace part V4b): the comments
 * on a shop's own order, as `listShopOrderComments` answers them and the order's page gets them.
 *
 * - `body` follows the recipient's rule (`showsRecipient`, 07 §5.2 rule 2), as `customer_note`
 *   does: people type a phone number or an address into any text box (04 §19), so a member
 *   without `shop.customer_contact.view`, and everybody once the window has closed, gets null.
 * - `author` says which side wrote it and, for the shop, who by role: `you`, `owner`, a member's
 *   role, `former_member`, or null for one written in the courier's own portal, which does not say.
 *   Never a name or an email address (07 §5.1 minimisation). `roles` comes from `shopRolesOf`.
 * - `kind` is `cancellation_request` for the word "Cancel booking" posts, which is no comment to
 *   read; it says so where the words are held back too.
 * - `courier_name` is the courier whose staff can read it: the order's parcel may have gone to
 *   another since. Null for a note for the team.
 * - `posting` is how the post of a comment for the courier went; null for any other.
 */
export function shopOrderCommentJson(
  comment: ShopOrderComment,
  viewer: { userId: string; readsWords: boolean },
  roles: ReadonlyMap<string, string>
) {
  return {
    id: comment.id,
    audience: comment.audience,
    kind: comment.kind,
    author: { type: comment.authorType, role: authorRole(comment.authorUserId, viewer, roles) },
    courier_name: comment.courierName,
    body: viewer.readsWords ? comment.body : null,
    posting: comment.posting,
    written_at: comment.writtenAt.toISOString(),
  }
}

function authorRole(
  authorUserId: string | null,
  viewer: { userId: string },
  roles: ReadonlyMap<string, string>
): string | null {
  if (authorUserId === null) return null
  return authorUserId === viewer.userId ? 'you' : (roles.get(authorUserId) ?? 'former_member')
}

// The answer of `addShopOrderComment`, kept with its key: never the words (06 §7.5).
export function addedCommentJson(comment: AddedComment) {
  return {
    id: comment.id,
    audience: comment.audience,
    posting: comment.posting,
    written_at: comment.writtenAt.toISOString(),
  }
}

export type ShopOrderCommentJson = ReturnType<typeof shopOrderCommentJson>
