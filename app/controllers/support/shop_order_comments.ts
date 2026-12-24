import type { HttpContext } from '@adonisjs/core/http'
import { DomainError } from '#exceptions/domain_error'
import { commentedShopOrder, shopOrderComments, showsRecipient } from '#modules/orders/queries'
import { shopMay } from '#modules/shops/permissions'
import { shopRolesOf } from '#modules/shops/queries'
import { cursorAfter, listRequest, oneOf, type ListRequest } from '#controllers/support/cursor'
import { ORDER_COMMENT_AUDIENCES, type OrderCommentAudience } from '#shared/orders/order_comment'
import { NEWEST_COMMENTS } from '#shared/ui/order_comments'
import { shopOrderCommentJson } from '#transformers/seller/shop_order_comment_transformer'

/*
 * The comments of one shop order, as `listShopOrderComments` answers them (docs/06 §6.3, §13.5;
 * vendor workspace part V4b) and the order's page shows them (part V4c), so a prop and an answer
 * cannot drift. Newest first: the reader begins at the end of the talk and loads earlier ones.
 */
export type ShopOrderCommentsQuery = { audience?: OrderCommentAudience; list: ListRequest }

// The closed parameter list of 06 §6.3: `audience`, `cursor`, `limit`.
export function shopOrderCommentsQuery(ctx: HttpContext, number: string): ShopOrderCommentsQuery {
  const audience = oneOf(ctx, 'audience', ORDER_COMMENT_AUDIENCES)
  return {
    audience,
    list: listRequest(ctx, {
      sort: 'written_desc',
      keyKind: 'timestamp',
      parameters: ['audience'],
      filters: { shop_order: number, audience },
    }),
  }
}

export async function shopOrderCommentList(
  ctx: HttpContext,
  number: string,
  query: ShopOrderCommentsQuery
) {
  const shopOrder = await commentedShopOrder(ctx.shop.id, number)
  if (!shopOrder) return null
  const { items, last } = await shopOrderComments(shopOrder.id, {
    audience: query.audience,
    limit: query.list.limit,
    seek: query.list.seek,
  })
  const authors = [...new Set(items.flatMap((item) => item.authorUserId ?? []))]
  const roles = await shopRolesOf(ctx.shop.id, authors)
  const viewer = {
    userId: ctx.auth.getUserOrFail().id,
    readsWords: showsRecipient(
      shopMay(ctx.shop.actor, 'shop.customer_contact.view'),
      shopOrder,
      new Date()
    ),
  }
  return {
    data: items.map((item) => shopOrderCommentJson(item, viewer, roles)),
    meta: {
      ...query.list.meta(last),
      words_hidden: !viewer.readsWords,
      shared_with: shopOrder.sharedWith,
    },
  }
}

/*
 * The newest comments of an order as its page's `comments` prop: `listShopOrderComments` without a
 * filter, not read from the page's own address, with a cursor that operation takes for the earlier
 * ones, which the member asks for.
 */
export async function newestShopOrderComments(ctx: HttpContext, number: string) {
  const filters = { shop_order: number, audience: undefined }
  const list = await shopOrderCommentList(ctx, number, {
    list: {
      limit: NEWEST_COMMENTS,
      seek: null,
      meta: (last) => ({
        limit: NEWEST_COMMENTS,
        next_cursor: cursorAfter({ sort: 'written_desc', filters }, last),
      }),
    },
  })
  if (!list) throw new DomainError('NOT_FOUND')
  return { items: list.data, meta: list.meta }
}
