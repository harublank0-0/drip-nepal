import router from '@adonisjs/core/services/router'
import { middleware } from '#start/kernel'
import { ORDER_NUMBER_PATTERN } from '#shared/constants/orders'

const AccountController = () => import('#controllers/account/identity/account_controller')
const OrdersController = () => import('#controllers/account/orders/orders_controller')
const MessagesController = () => import('#controllers/storefront/messaging/messages_controller')

/*
 * Account pages (docs/08 §2.4), GET only (ADR-0004 decision 6), rendered in
 * the browser (config/inertia.ts), behind `auth`: a guest is sent to
 * `/login` with the page as `return_to` (docs/09 §5.4). M1 part 6a adds the
 * profile and the security page, part 6b the address book, and R1-S part 5c
 * the orders (`/account/orders`, `/account/orders/{orderNumber}`); shops and
 * support cases come with their milestones. An order's number has the
 * order-complete page's matcher (`ORDER_NUMBER_PATTERN`), so any other
 * segment is the router's 404 page and every other miss is the controller's,
 * the same page. Page routes keep dotted names (docs/09 §4.3).
 *
 * The Messages page, `/messages` (chat parts C2 and C3, docs/08 §2.4), is one route with two
 * pages, and sits here because the account page is the first of them though its path is not under
 * `/account`: it has no `auth`, so a visitor without an account gets the guest's page of the
 * storefront (rendered on the server, with the guest browser's own chats) where `auth` once sent
 * them to `/login`, and the controller answers the 404 page to everyone while chat is off.
 */
router
  .group(() => {
    router.get('/', [AccountController, 'overview']).as('overview')
    router.get('/orders', [OrdersController, 'index']).as('orders')
    router
      .get('/orders/:orderNumber', [OrdersController, 'show'])
      .as('order')
      .where('orderNumber', { match: ORDER_NUMBER_PATTERN })
    router.get('/addresses', [AccountController, 'addresses']).as('addresses')
    router.get('/security', [AccountController, 'security']).as('security')
  })
  .prefix('/account')
  .as('account')
  .use(middleware.auth())

router.get('/messages', [MessagesController, 'index']).as('messages')
