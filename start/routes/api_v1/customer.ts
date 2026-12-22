import router from '@adonisjs/core/services/router'
import { middleware } from '#start/kernel'

const AddressesController = () =>
  import('#controllers/api/v1/customer/identity/addresses_controller')
const CartController = () => import('#controllers/api/v1/customer/cart/cart_controller')
const ChatCodesController = () =>
  import('#controllers/api/v1/customer/messaging/chat_codes_controller')
const ChatLinksController = () =>
  import('#controllers/api/v1/customer/messaging/chat_links_controller')
const ChatPhotosController = () =>
  import('#controllers/api/v1/customer/messaging/chat_photos_controller')
const CheckoutController = () => import('#controllers/api/v1/customer/checkout/checkout_controller')
const ConversationsController = () =>
  import('#controllers/api/v1/customer/messaging/conversations_controller')
const MyOrdersController = () => import('#controllers/api/v1/customer/orders/my_orders_controller')
const TrackedOrdersController = () =>
  import('#controllers/api/v1/customer/orders/tracked_orders_controller')
const OrderLookupController = () =>
  import('#controllers/api/v1/customer/orders/order_lookup_controller')

/*
 * Customer JSON operations (docs/06 §13.4). M1 part 6b adds the address
 * book (`listAddresses`, `createAddress`, `updateAddress`, `deleteAddress`),
 * behind `auth`, and R1-S part 5c the account's orders (`listMyOrders`,
 * `getMyOrder`) in the same group; shop applications and support cases come
 * with their milestones. `:addressId` must look like a UUID (the matcher of
 * start/routes.ts), so anything else answers 404 like a missing address.
 * `:orderNumber` has the global matcher of start/routes.ts, which upper-cases
 * it (06 §3.1: any case matches); a number that names no order of the caller's
 * is the controller's 404.
 * Route names are the operationIds (docs/09 §3.3). CSRF applies to every
 * unsafe route here.
 *
 * The cart (R1-S part 4a: `getCart`, `addCartItem`, `updateCartItem`,
 * `removeCartItem`) is a group of its own, without `auth`: a guest has a
 * cart too (01 AC-FR-CART-001-4), found by the `dripnepal_cart` cookie, and
 * `silent_auth` has loaded the user when there is one. The API limits
 * middleware charges a guest's cart calls nothing: the controller charges
 * them (`cart_add`, `cart_guest`, `cart_guest_ip`; see its header).
 * `:cartItemId` must look like a UUID, so anything else answers 404 like a
 * missing line.
 *
 * `quoteCheckout` (R1-S part 4e) is in a group of its own for the same reason,
 * without `auth`: a guest may price a cart with their contact and address in
 * the body (01 §4.7). A signed-in user takes `api_user` in the API limits
 * middleware; the controller charges a guest as it charges the cart's calls
 * (`admit`). CSRF applies, as to every unsafe route here.
 *
 * `placeOrder` (R1-S part 4f) is in that group too, without `auth`: a guest may
 * place a COD order (part 4f-ii), and the controller tells the two callers apart
 * by whether a user is signed in. A signed-in user takes `place_order`, which the
 * controller charges; a guest takes the cart admission, `place_order_guest` and
 * `guest_orders` (06 §9.1).
 *
 * `lookupOrder` (name proposed; R1-S part 5a) is in a group of its own, without
 * `auth`: a guest finds an order with its number and the mobile number given at
 * checkout (01 §4.7, 07 §4.6). The controller charges `order_lookup` and
 * `order_lookup_number` itself, so the operation is in `OWN_LIMIT_OPERATIONS`.
 * CSRF applies, as to every unsafe route here.
 *
 * The customer's chat operations (`startConversation`, `sendMessage`, `listMyConversations`,
 * `listConversationMessages`, `markConversationRead`; chat part C2, proposed), chat's email code
 * (`requestChatCode`, `verifyChatCode`; chat part C3, proposed), the press on the link in an email
 * about an answer (`openChatLink`; chat part C4, proposed), the press on the stop page of a reply
 * email (`setChatEmails`; chat part C4, proposed) and `closeGuestChats` (chat part C3, proposed)
 * are in a group of their own, without `auth`, since guests use the same paths: the controller
 * answers 401 `UNAUTHENTICATED` itself when no user is signed in and no known guest browser is
 * named, except for the start with `guest`, the request for a code and the press on a link, for
 * which a well-formed cookie is enough, and `closeGuestChats` and `setChatEmails`, which need
 * neither. After that a signed-in user takes `api_user` in the API limits middleware, as every
 * route here does, and a guest takes its call limit in the controller. `startConversation` and
 * `sendMessage` take the limits on messages there too (chat part C6). `:conversationId` must look
 * like a UUID (the matcher of start/routes.ts), so anything else answers 404 like a missing
 * conversation, and the paths `/conversations/code`, `/conversations/code/verify`,
 * `/conversations/open`, `/conversations/emails` and `/conversations/browser` match no
 * conversation. CSRF applies, as to every unsafe route here. The customer's block of a shop and its
 * lifting (`blockConversation`, `unblockConversation`; chat part C6, proposed) are in the same
 * group, and so is their email switch inside chat (`setConversationEmails`; chat part C6,
 * proposed). The upload of a chat photo (`createChatPhoto`, `getChatPhoto`, `completeChatPhoto`; chat
 * part C5, proposed) is too, and `:photoId` takes the same UUID matcher. So does its view,
 * `viewChatPhoto`, whose `:size` matches `thumb` and `full` only (start/routes.ts), so any other
 * word is the 404 of an unknown address. It is in `OWN_LIMIT_OPERATIONS` and
 * `USER_LIMIT_OPERATIONS`: a signed-in user takes `chat_photo_view` in the API limits middleware
 * and no `api_user`, and the controller takes a guest's point of it (06 §9.1).
 */
router
  .group(() => {
    router.get('/me/addresses', [AddressesController, 'listAddresses']).as('listAddresses')
    router.post('/me/addresses', [AddressesController, 'createAddress']).as('createAddress')
    router
      .patch('/me/addresses/:addressId', [AddressesController, 'updateAddress'])
      .as('updateAddress')
    router
      .delete('/me/addresses/:addressId', [AddressesController, 'deleteAddress'])
      .as('deleteAddress')
    router.get('/me/orders', [MyOrdersController, 'listMyOrders']).as('listMyOrders')
    router.get('/me/orders/:orderNumber', [MyOrdersController, 'getMyOrder']).as('getMyOrder')
    router
      .post('/me/orders/:orderNumber/shop-orders/:shopOrderNumber/cancel', [
        MyOrdersController,
        'cancelMyShopOrder',
      ])
      .as('cancelMyShopOrder')
  })
  .prefix('/api/v1')
  .use(middleware.auth())

router
  .group(() => {
    router.get('/cart', [CartController, 'getCart']).as('getCart')
    router.post('/cart/items', [CartController, 'addCartItem']).as('addCartItem')
    router.patch('/cart/items/:cartItemId', [CartController, 'updateCartItem']).as('updateCartItem')
    router
      .delete('/cart/items/:cartItemId', [CartController, 'removeCartItem'])
      .as('removeCartItem')
  })
  .prefix('/api/v1')

router
  .group(() => {
    router.post('/checkout/quote', [CheckoutController, 'quoteCheckout']).as('quoteCheckout')
    router.post('/checkout/orders', [CheckoutController, 'placeOrder']).as('placeOrder')
  })
  .prefix('/api/v1')

router
  .group(() => {
    router.post('/orders/lookup', [OrderLookupController, 'lookupOrder']).as('lookupOrder')
    router
      .post('/orders/:orderNumber/shop-orders/:shopOrderNumber/cancel', [
        TrackedOrdersController,
        'cancelTrackedShopOrder',
      ])
      .as('cancelTrackedShopOrder')
  })
  .prefix('/api/v1')

router
  .group(() => {
    router
      .post('/conversations', [ConversationsController, 'startConversation'])
      .as('startConversation')
    router
      .post('/conversations/code', [ChatCodesController, 'requestChatCode'])
      .as('requestChatCode')
    router
      .post('/conversations/code/verify', [ChatCodesController, 'verifyChatCode'])
      .as('verifyChatCode')
    router.post('/conversations/open', [ChatLinksController, 'openChatLink']).as('openChatLink')
    router.post('/conversations/emails', [ChatLinksController, 'setChatEmails']).as('setChatEmails')
    router
      .delete('/conversations/browser', [ConversationsController, 'closeGuestChats'])
      .as('closeGuestChats')
    router
      .post('/conversations/:conversationId/messages', [ConversationsController, 'sendMessage'])
      .as('sendMessage')
    router
      .get('/conversations', [ConversationsController, 'listMyConversations'])
      .as('listMyConversations')
    router
      .get('/conversations/:conversationId/messages', [
        ConversationsController,
        'listConversationMessages',
      ])
      .as('listConversationMessages')
    router
      .post('/conversations/:conversationId/read', [
        ConversationsController,
        'markConversationRead',
      ])
      .as('markConversationRead')
    router
      .post('/conversations/:conversationId/block', [ConversationsController, 'blockConversation'])
      .as('blockConversation')
    router
      .delete('/conversations/:conversationId/block', [
        ConversationsController,
        'unblockConversation',
      ])
      .as('unblockConversation')
    router
      .post('/conversations/:conversationId/emails', [
        ConversationsController,
        'setConversationEmails',
      ])
      .as('setConversationEmails')
    router
      .post('/conversations/:conversationId/photos', [ChatPhotosController, 'createChatPhoto'])
      .as('createChatPhoto')
    router
      .get('/conversations/:conversationId/photos/:photoId', [ChatPhotosController, 'getChatPhoto'])
      .as('getChatPhoto')
    router
      .post('/conversations/:conversationId/photos/:photoId/complete', [
        ChatPhotosController,
        'completeChatPhoto',
      ])
      .as('completeChatPhoto')
    router
      .get('/conversations/:conversationId/photos/:photoId/:size', [
        ChatPhotosController,
        'viewChatPhoto',
      ])
      .as('viewChatPhoto')
  })
  .prefix('/api/v1')
