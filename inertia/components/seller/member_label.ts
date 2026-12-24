import type { t } from '~/lib/i18n'

/*
 * Who of the shop did something, by the role the server answers for a member (07 §5.1: never a name
 * or an email address): the stock history's rows and the comments on an order.
 */
export const MEMBER_LABEL: Record<string, Parameters<typeof t>[0]> = {
  you: 'seller.member.you',
  owner: 'seller.role.owner',
  manager: 'seller.role.manager',
  catalog_editor: 'seller.role.catalog_editor',
  order_fulfiller: 'seller.role.order_fulfiller',
  viewer: 'seller.role.viewer',
  former_member: 'seller.member.former',
}
