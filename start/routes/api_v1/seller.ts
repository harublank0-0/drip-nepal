import router from '@adonisjs/core/services/router'
import { middleware } from '#start/kernel'

const ShopsController = () => import('#controllers/api/v1/seller/shops/shops_controller')
const ShippingController = () => import('#controllers/api/v1/seller/shops/shipping_controller')
const LogisticsController = () => import('#controllers/seller/logistics_controller')
const CourierBookingsController = () => import('#controllers/seller/courier_bookings_controller')
const ProductsController = () => import('#controllers/api/v1/seller/catalog/products_controller')
const InventoryItemsController = () =>
  import('#controllers/api/v1/seller/inventory/inventory_items_controller')
const MediaUploadsController = () =>
  import('#controllers/api/v1/seller/media/media_uploads_controller')
const ShopOrdersController = () =>
  import('#controllers/api/v1/seller/orders/shop_orders_controller')
const ShopReportsController = () =>
  import('#controllers/api/v1/seller/orders/shop_reports_controller')
const ShopConversationsController = () =>
  import('#controllers/api/v1/seller/messaging/shop_conversations_controller')
const ShopChatPhotosController = () =>
  import('#controllers/api/v1/seller/messaging/shop_chat_photos_controller')

/*
 * Seller JSON operations (docs/06 §13.5, §13.8): the shop reads of R1-S part 1a, the profile edit
 * of part 1b, the shipping of part 1c, the product drafts of part 2a, the variants of part 2b, the
 * stock of part 2c, the uploads and the product gallery of part 2d, the publish lifecycle of part
 * 2e, the upload state read of part 2g-i, the order list and detail of part 6a, accepting and
 * rejecting an order of part 6b-i, the delivery queue of the vendor workspace's part V4a
 * (`listShopParcels`, proposed) and the comments on an order of its part V4b
 * (`listShopOrderComments`, `addShopOrderComment`; proposed), the M6 courier work and the shop's chat of chat part C2
 * (`listShopConversations`, `listShopConversationMessages`, `sendShopMessage`,
 * `markShopConversationRead`; proposed, 06 §13.8), its block of a customer in one chat of chat part
 * C6 (`blockShopConversation`, `unblockShopConversation`; proposed), its mark as unread and email
 * switch (`markShopConversationUnread`, `setShopChatEmails`; chat part C6, proposed) and the upload
 * of the shop's chat photos of chat part C5 (`createShopChatPhoto`, `getShopChatPhoto`,
 * `completeShopChatPhoto`; proposed) and their view (`viewShopChatPhoto`), whose `:size` matches
 * `thumb` and `full` only (start/routes.ts) and which takes a point of `chat_photo_view` in the API
 * limits middleware in place of `api_user`. `sendShopMessage` takes the member's limits on messages
 * in its controller, on top of `api_user` (chat part C6). `listMyShops` is the one seller route
 * outside `{shopSlug}`: `auth` only, the `session` requirement of docs/07 §4.5. `:shopOrderNumber`
 * has the global matcher of start/routes.ts, which upper-cases it (06 §3.1: any case matches); a
 * number that names no shop order of the shop's is the controller's 404. `:conversationId` has the
 * UUID matcher of start/routes.ts (the customer's chat routes share it), so anything else answers
 * 404 like a missing conversation; another shop's conversation is the controller's 404 with the
 * same body. Every other route runs `auth`, then `sellerContext` on the exact `:shopSlug` segment
 * (T-SEC-005, T-SEC-037); the controllers check the permission and the status gate. Route names are
 * the operationIds (docs/09 §3.3).
 */
router
  .get('/api/v1/seller/shops', [ShopsController, 'listMyShops'])
  .as('listMyShops')
  .use(middleware.auth())

router
  .group(() => {
    router.get('/', [ShopsController, 'getSellerShop']).as('getSellerShop')
    router.patch('/', [ShopsController, 'updateShopProfile']).as('updateShopProfile')
    router.patch('/storefront', [ShopsController, 'updateStorefront']).as('updateStorefront')
    router.get('/shipping', [ShippingController, 'show']).as('getShopShipping')
    router.put('/shipping', [ShippingController, 'replace']).as('replaceShopShipping')
    router.get('/products', [ProductsController, 'index']).as('listShopProducts')
    router.post('/products', [ProductsController, 'store']).as('createProduct')
    router
      .get('/products/:productId', [ProductsController, 'show'])
      .as('getShopProduct')
      .where('productId', router.matchers.uuid())
    router
      .patch('/products/:productId', [ProductsController, 'update'])
      .as('updateProduct')
      .where('productId', router.matchers.uuid())
    router
      .put('/products/:productId/variants', [ProductsController, 'replaceVariants'])
      .as('replaceProductVariants')
      .where('productId', router.matchers.uuid())
    router
      .put('/products/:productId/media', [ProductsController, 'replaceMedia'])
      .as('replaceProductMedia')
      .where('productId', router.matchers.uuid())
    router
      .post('/products/:productId/publish', [ProductsController, 'publish'])
      .as('publishProduct')
      .where('productId', router.matchers.uuid())
    router
      .post('/products/:productId/unpublish', [ProductsController, 'unpublish'])
      .as('unpublishProduct')
      .where('productId', router.matchers.uuid())
    router
      .post('/products/:productId/archive', [ProductsController, 'archive'])
      .as('archiveProduct')
      .where('productId', router.matchers.uuid())
    router
      .post('/products/:productId/restore', [ProductsController, 'restore'])
      .as('restoreProduct')
      .where('productId', router.matchers.uuid())
    router.get('/inventory', [InventoryItemsController, 'index']).as('listInventory')
    router
      .put('/inventory/low-stock-threshold', [InventoryItemsController, 'replaceThreshold'])
      .as('setLowStockThreshold')
    router
      .post('/inventory/:variantId/adjustments', [InventoryItemsController, 'adjust'])
      .as('adjustInventory')
      .where('variantId', router.matchers.uuid())
    router
      .post('/inventory/:variantId/stocktake', [InventoryItemsController, 'stocktake'])
      .as('stocktakeInventory')
      .where('variantId', router.matchers.uuid())
    router.post('/media/uploads', [MediaUploadsController, 'store']).as('createMediaUpload')
    router
      .post('/media/:mediaAssetId/complete', [MediaUploadsController, 'complete'])
      .as('completeMediaUpload')
      .where('mediaAssetId', router.matchers.uuid())
    router
      .get('/media/:mediaAssetId', [MediaUploadsController, 'show'])
      .as('getMediaUpload')
      .where('mediaAssetId', router.matchers.uuid())
    router.get('/orders', [ShopOrdersController, 'listShopOrders']).as('listShopOrders')
    router.get('/parcels', [ShopOrdersController, 'listShopParcels']).as('listShopParcels')
    router
      .get('/reports/sales.csv', [ShopReportsController, 'exportShopSales'])
      .as('exportShopSales')
    router.get('/reports/cash.csv', [ShopReportsController, 'exportShopCash']).as('exportShopCash')
    router
      .get('/orders/:shopOrderNumber', [ShopOrdersController, 'getShopOrder'])
      .as('getShopOrder')
    router
      .post('/orders/:shopOrderNumber/accept', [ShopOrdersController, 'acceptShopOrder'])
      .as('acceptShopOrder')
    router
      .post('/orders/:shopOrderNumber/reject', [ShopOrdersController, 'rejectShopOrder'])
      .as('rejectShopOrder')
    router
      .post('/orders/:shopOrderNumber/phone-confirmation', [
        ShopOrdersController,
        'recordPhoneConfirmation',
      ])
      .as('recordPhoneConfirmation')
    router
      .get('/orders/:shopOrderNumber/comments', [ShopOrdersController, 'listShopOrderComments'])
      .as('listShopOrderComments')
    router
      .post('/orders/:shopOrderNumber/comments', [ShopOrdersController, 'addShopOrderComment'])
      .as('addShopOrderComment')
    router
      .post('/orders/:shopOrderNumber/fulfillment-events', [
        ShopOrdersController,
        'recordFulfillmentEvent',
      ])
      .as('recordFulfillmentEvent')
    router
      .post('/orders/:shopOrderNumber/cod-collection', [
        ShopOrdersController,
        'recordCodCollection',
      ])
      .as('recordCodCollection')
    router
      .get('/conversations', [ShopConversationsController, 'listShopConversations'])
      .as('listShopConversations')
    router
      .get('/conversations/:conversationId/messages', [
        ShopConversationsController,
        'listShopConversationMessages',
      ])
      .as('listShopConversationMessages')
    router
      .post('/conversations/:conversationId/messages', [
        ShopConversationsController,
        'sendShopMessage',
      ])
      .as('sendShopMessage')
    router
      .post('/conversations/:conversationId/read', [
        ShopConversationsController,
        'markShopConversationRead',
      ])
      .as('markShopConversationRead')
    router
      .post('/conversations/:conversationId/block', [
        ShopConversationsController,
        'blockShopConversation',
      ])
      .as('blockShopConversation')
    router
      .delete('/conversations/:conversationId/block', [
        ShopConversationsController,
        'unblockShopConversation',
      ])
      .as('unblockShopConversation')
    router
      .post('/conversations/:conversationId/unread', [
        ShopConversationsController,
        'markShopConversationUnread',
      ])
      .as('markShopConversationUnread')
    router
      .post('/conversations/emails', [ShopConversationsController, 'setShopChatEmails'])
      .as('setShopChatEmails')
    router
      .post('/conversations/:conversationId/photos', [
        ShopChatPhotosController,
        'createShopChatPhoto',
      ])
      .as('createShopChatPhoto')
    router
      .get('/conversations/:conversationId/photos/:photoId', [
        ShopChatPhotosController,
        'getShopChatPhoto',
      ])
      .as('getShopChatPhoto')
    router
      .post('/conversations/:conversationId/photos/:photoId/complete', [
        ShopChatPhotosController,
        'completeShopChatPhoto',
      ])
      .as('completeShopChatPhoto')
    router
      .get('/conversations/:conversationId/photos/:photoId/:size', [
        ShopChatPhotosController,
        'viewShopChatPhoto',
      ])
      .as('viewShopChatPhoto')
    router.get('/logistics', [LogisticsController, 'show']).as('getLogisticsSettings')
    router.put('/logistics', [LogisticsController, 'replace']).as('replaceLogisticsSettings')
    router
      .post('/courier-accounts', [LogisticsController, 'createAccount'])
      .as('createShopCourierAccount')
    router
      .post('/courier-accounts/:accountId/credentials', [LogisticsController, 'rekeyAccount'])
      .as('rekeyShopCourierAccount')
      .where('accountId', router.matchers.uuid())
    router
      .post('/courier-accounts/:accountId/disable', [LogisticsController, 'disableAccount'])
      .as('disableShopCourierAccount')
      .where('accountId', router.matchers.uuid())
    router
      .post('/pickup-addresses', [LogisticsController, 'createPickupAddress'])
      .as('createPickupAddress')
    router
      .patch('/pickup-addresses/:addressId', [LogisticsController, 'updatePickupAddress'])
      .as('updatePickupAddress')
      .where('addressId', router.matchers.uuid())
    router
      .delete('/pickup-addresses/:addressId', [LogisticsController, 'archivePickupAddress'])
      .as('archivePickupAddress')
      .where('addressId', router.matchers.uuid())
    router
      .get('/orders/:shopOrderNumber/courier-booking-options', [
        CourierBookingsController,
        'options',
      ])
      .as('getCourierBookingOptions')
    router
      .post('/orders/:shopOrderNumber/courier-booking', [CourierBookingsController, 'book'])
      .as('bookCourierShipment')
    router
      .post('/orders/:shopOrderNumber/courier-booking/cancel', [
        CourierBookingsController,
        'cancel',
      ])
      .as('cancelCourierBooking')
    router
      .post('/orders/:shopOrderNumber/courier-booking/cancellation', [
        CourierBookingsController,
        'recordCancellation',
      ])
      .as('recordCourierCancellation')
  })
  .prefix('/api/v1/seller/shops/:shopSlug')
  .use([middleware.auth(), middleware.sellerContext({ requirement: 'shop.member' })])
