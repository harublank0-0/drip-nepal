import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import {
  SHOP_PERMISSIONS,
  shopGateAllows,
  shopMay,
  type ShopGate,
  type ShopPermission,
} from '#modules/shops/permissions'
import type { SellerActor, SellerContext } from '#modules/shops/queries'
import type { Browser } from '#tests/support/browser'
import { signIn } from '#tests/support/courier_http'
import { chatSwitchedOn } from '#tests/support/live'
import { fakeObjectStorage } from '#tests/support/object_storage'
import { requestRoute, sellerRoutes, type WalkedRoute } from '#tests/support/route_walk'
import { insertUser } from '#tests/support/schema_rows'
import { addMember, createOwnerShop, setShopStatus } from '#tests/support/shops'

/*
 * The seller permission matrix, generated from the route list (docs/07 §4.9):
 * - T-SEC-030: every seller route and page × the owner and every role. A role without the route's
 *   permission is 403 `FORBIDDEN`; one that has it is neither refused nor sent away. A route that
 *   has no entry below fails, so a new one cannot come without its requirement.
 * - T-SEC-031: every route × every status of the shop, for the owner: 403 `SHOP_NOT_ACTIVE` where
 *   the gate of docs/07 §4.4 is closed.
 * - T-SEC-001 (a) and (d): another shop's owner and a removed member get 404 on every route.
 *
 * The expected answers use `shopMay` and `shopGateAllows`, so what is tested here is that each
 * route asks. What the two functions answer is pinned by T-SEC-030 in
 * tests/functional/ui/seller_pages.spec.ts and T-SEC-031 in tests/unit/ui/shop_access.spec.ts.
 *
 * Requests carry an empty body and IDs of nothing, so nothing is written: the permission and the
 * gate come before the body and the record (docs/06 §4.4). `completeMediaUpload` and
 * `getMediaUpload` ask by the kind of the upload they load, so here they are 404 to every member;
 * tests/functional/media/media_uploads.spec.ts asks them with a real one.
 */
type Asks = readonly [permission: ShopPermission | 'shop.member', gate: ShopGate]

// docs/07 §4.5 (operation → permission) and §4.4 (status gates).
const ASKS: Record<string, Asks | 'by the upload'> = {
  'getSellerShop': ['shop.member', 'member'],
  'updateShopProfile': ['shop.profile.manage', 'profile'],
  'updateStorefront': ['shop.profile.manage', 'storefront'],
  'getShopShipping': ['shop.member', 'member'],
  'replaceShopShipping': ['shop.shipping.manage', 'profile'],
  'listShopProducts': ['shop.products.view', 'products_view'],
  'createProduct': ['shop.products.edit', 'products_edit'],
  'getShopProduct': ['shop.products.view', 'products_view'],
  'updateProduct': ['shop.products.edit', 'products_edit'],
  'replaceProductVariants': ['shop.products.edit', 'products_edit'],
  'replaceProductMedia': ['shop.products.edit', 'products_edit'],
  'publishProduct': ['shop.products.publish', 'products_edit'],
  'unpublishProduct': ['shop.products.publish', 'products_edit'],
  'archiveProduct': ['shop.products.edit', 'products_edit'],
  'restoreProduct': ['shop.products.edit', 'products_edit'],
  'listInventory': ['shop.products.view', 'products_view'],
  'setLowStockThreshold': ['shop.inventory.adjust', 'products_edit'],
  'adjustInventory': ['shop.inventory.adjust', 'products_edit'],
  'stocktakeInventory': ['shop.inventory.adjust', 'products_edit'],
  'createMediaUpload': ['shop.products.edit', 'products_edit'],
  'completeMediaUpload': 'by the upload',
  'getMediaUpload': 'by the upload',
  'listShopOrders': ['shop.orders.view', 'orders_view'],
  'listShopParcels': ['shop.orders.view', 'orders_view'],
  'getShopOrder': ['shop.orders.view', 'orders_view'],
  'acceptShopOrder': ['shop.orders.process', 'orders_process'],
  'rejectShopOrder': ['shop.orders.process', 'orders_process'],
  'recordPhoneConfirmation': ['shop.orders.process', 'orders_process'],
  'listShopOrderComments': ['shop.orders.view', 'orders_view'],
  'addShopOrderComment': ['shop.orders.process', 'orders_process'],
  'recordFulfillmentEvent': ['shop.orders.process', 'orders_process'],
  'recordCodCollection': ['shop.orders.process', 'orders_process'],
  'getCourierBookingOptions': ['shop.orders.process', 'orders_process'],
  'bookCourierShipment': ['shop.orders.process', 'orders_process'],
  'cancelCourierBooking': ['shop.orders.process', 'orders_process'],
  'recordCourierCancellation': ['shop.orders.process', 'orders_process'],
  'exportShopSales': ['shop.finance.view', 'orders_view'],
  'exportShopCash': ['shop.finance.view', 'orders_view'],
  'listShopConversations': ['shop.messages.reply', 'messages_view'],
  'listShopConversationMessages': ['shop.messages.reply', 'messages_view'],
  'sendShopMessage': ['shop.messages.reply', 'messages_reply'],
  'markShopConversationRead': ['shop.messages.reply', 'messages_view'],
  'blockShopConversation': ['shop.messages.reply', 'messages_view'],
  'unblockShopConversation': ['shop.messages.reply', 'messages_view'],
  'markShopConversationUnread': ['shop.messages.reply', 'messages_view'],
  'setShopChatEmails': ['shop.messages.reply', 'messages_view'],
  'createShopChatPhoto': ['shop.messages.reply', 'messages_reply'],
  'getShopChatPhoto': ['shop.messages.reply', 'messages_view'],
  'completeShopChatPhoto': ['shop.messages.reply', 'messages_reply'],
  'viewShopChatPhoto': ['shop.messages.reply', 'messages_view'],
  'getLogisticsSettings': ['shop.shipping.manage', 'logistics'],
  'replaceLogisticsSettings': ['shop.shipping.manage', 'logistics'],
  'createShopCourierAccount': ['shop.courier_accounts.manage', 'courier_accounts'],
  'rekeyShopCourierAccount': ['shop.courier_accounts.manage', 'courier_accounts'],
  'disableShopCourierAccount': ['shop.courier_accounts.manage', 'courier_accounts'],
  'createPickupAddress': ['shop.shipping.manage', 'logistics'],
  'updatePickupAddress': ['shop.shipping.manage', 'logistics'],
  'archivePickupAddress': ['shop.shipping.manage', 'logistics'],
  'seller.overview': ['shop.member', 'member'],
  'seller.settings': ['shop.member', 'member'],
  'seller.shipping': ['shop.member', 'member'],
  'seller.preview': ['shop.member', 'member'],
  'seller.preview.products': ['shop.member', 'member'],
  'seller.products': ['shop.products.view', 'products_view'],
  'seller.products.new': ['shop.products.edit', 'products_edit'],
  'seller.products.edit': ['shop.products.view', 'products_view'],
  'seller.inventory': ['shop.products.view', 'products_view'],
  'seller.inventory.history': ['shop.products.view', 'products_view'],
  'seller.orders': ['shop.orders.view', 'orders_view'],
  'seller.order': ['shop.orders.view', 'orders_view'],
  'seller.delivery': ['shop.orders.view', 'orders_view'],
  'seller.reports': ['shop.finance.view', 'orders_view'],
  'seller.finance': ['shop.finance.view', 'orders_view'],
  'seller.messages': ['shop.messages.reply', 'messages_view'],
  'seller.messages.conversation': ['shop.messages.reply', 'messages_view'],
}

const ROLES = ['owner', 'manager', 'catalog_editor', 'order_fulfiller', 'viewer'] as const

const NOTHING = {
  productId: randomUUID(),
  variantId: randomUUID(),
  mediaAssetId: randomUUID(),
  shopOrderNumber: 'DN-ZZZZZZZ-1',
  conversationId: randomUUID(),
  photoId: randomUUID(),
  size: 'thumb',
  accountId: randomUUID(),
  addressId: randomUUID(),
}

// `createMediaUpload` must know the kind before it can ask (docs/07 §4.8), so its body is a whole one.
const BODIES: Record<string, unknown> = {
  createMediaUpload: { kind: 'product_image', mime: 'image/jpeg', bytes: 1 },
}

type Answer = { status: number; code: string | null }

async function answers(browser: Browser, shopSlug: string, routes: WalkedRoute[]) {
  const all = new Map<string, Answer>()
  for (const route of routes) {
    const body = BODIES[route.name]
    const answer = await requestRoute(browser, route, { ...NOTHING, shopSlug }, { body })
    all.set(route.name, { status: answer.status, code: answer.body?.code ?? null })
  }
  return all
}

// Every answer that is not what `expected` says, so one run names all of them.
function wrong(
  got: Map<string, Answer>,
  routes: WalkedRoute[],
  expected: (asks: Asks | 'by the upload') => Answer | 'served'
) {
  const lines = routes.flatMap((route) => {
    const want = expected(ASKS[route.name])
    const { status, code } = got.get(route.name)!
    const right =
      want === 'served'
        ? status !== 401 && status !== 403 && status < 500 && !(status >= 300 && status < 400)
        : status === want.status && (route.page || code === want.code)
    return right ? [] : [`${route.name}: ${status} ${code}, not ${JSON.stringify(want)}`]
  })
  return lines.join('\n')
}

test.group('T-SEC-030 the seller permission matrix', (group) => {
  group.each.timeout(60_000)
  // With chat or the storage off, their routes answer 503 before or instead of what is asked here.
  group.each.setup(chatSwitchedOn)
  group.each.setup(() => fakeObjectStorage().restore)

  test('T-SEC-030 every seller route and page has a declared requirement, and no other is declared', ({
    assert,
  }) => {
    const names = sellerRoutes().map((route) => route.name)
    assert.sameMembers(names, Object.keys(ASKS))
    assert.lengthOf(new Set(names), names.length)
    // Every permission a member can hold is one that this table or its page knows.
    const asked = new Set(
      Object.values(ASKS).flatMap((asks) => (asks === 'by the upload' ? [] : asks[0]))
    )
    const unused = Object.keys(SHOP_PERMISSIONS).filter((slug) => !asked.has(slug as never))
    assert.sameMembers(unused, [
      // Not built yet, and the contact's field-level one (docs/07 §4.5).
      'shop.staff.manage',
      'shop.payout_account.manage',
      'shop.customer_contact.view',
    ])
  })

  test('T-SEC-030 {$self} is refused every route whose permission it does not hold, and no other')
    .with([...ROLES])
    .run(async ({ assert }, role) => {
      const shop = await createOwnerShop()
      const userId = role === 'owner' ? shop.ownerId : await addMember(shop.shopId, role)
      const routes = sellerRoutes()
      const got = await answers(await signIn(userId), shop.slug, routes)
      assert.equal(
        wrong(got, routes, (asks) => {
          if (asks === 'by the upload') return { status: 404, code: 'NOT_FOUND' }
          if (asks[0] === 'shop.member' || shopMay(role, asks[0])) return 'served'
          return { status: 403, code: 'FORBIDDEN' }
        }),
        ''
      )
    })

  test('T-SEC-031 a shop that is {status} {mode} closes every route of its gate, and no other')
    .with([
      { status: 'pending_review', mode: null },
      { status: 'rejected', mode: null },
      { status: 'suspended', mode: 'fulfill_existing' },
      { status: 'suspended', mode: 'frozen' },
      { status: 'closed', mode: null },
    ] as const)
    .run(async ({ assert }, { status, mode }) => {
      const shop = await createOwnerShop()
      await setShopStatus(shop.shopId, status, mode)
      const context = { status, suspensionMode: mode, actor: 'owner' as SellerActor }
      const routes = sellerRoutes()
      const got = await answers(await signIn(shop.ownerId), shop.slug, routes)
      assert.equal(
        wrong(got, routes, (asks) => {
          if (asks === 'by the upload') return { status: 404, code: 'NOT_FOUND' }
          if (shopGateAllows(context as SellerContext, asks[1])) return 'served'
          return { status: 403, code: 'SHOP_NOT_ACTIVE' }
        }),
        ''
      )
    })

  test('T-SEC-001 another shop’s owner, a removed member and a customer get the 404 of an unknown shop on every route', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    const other = await createOwnerShop()
    const removed = await addMember(shop.shopId, 'manager', 'removed')
    const routes = sellerRoutes()
    const unknown = `no-such-shop-${randomUUID().slice(0, 8)}`
    for (const userId of [other.ownerId, removed, await insertUser()]) {
      const browser = await signIn(userId)
      const got = await answers(browser, shop.slug, routes)
      assert.equal(
        wrong(got, routes, () => ({ status: 404, code: 'NOT_FOUND' })),
        ''
      )
      assert.deepEqual(got, await answers(browser, unknown, routes))
    }
  })
})
