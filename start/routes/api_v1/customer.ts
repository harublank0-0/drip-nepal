import router from '@adonisjs/core/services/router'
import { middleware } from '#start/kernel'

const AddressesController = () =>
  import('#controllers/api/v1/customer/identity/addresses_controller')
const CartController = () => import('#controllers/api/v1/customer/cart/cart_controller')

/*
 * Customer JSON operations (docs/06 §13.4). M1 part 6b adds the address
 * book (`listAddresses`, `createAddress`, `updateAddress`, `deleteAddress`),
 * behind `auth`; orders, shop applications and support cases come with their
 * milestones. `:addressId` must look like a UUID (the matcher of
 * start/routes.ts), so anything else answers 404 like a missing address.
 * Route names are the operationIds (docs/09 §3.3). CSRF applies to every
 * unsafe route here.
 *
 * The cart (R1-S part 4a: `getCart`, `addCartItem`, `updateCartItem`,
 * `removeCartItem`) is a group of its own, without `auth`: a guest has a
 * cart too (01 AC-FR-CART-001-4), found by the `dripnepal_cart` cookie, and
 * `silent_auth` has loaded the user when there is one. The API limits
 * middleware charges a guest's cart calls nothing: the controller charges
 * `cart_add` on `addCartItem` and, for a guest, `cart_guest` on the other
 * three (with a cookie) and `cart_create_ip` on the add that makes a cart.
 * `:cartItemId` must look like a UUID, so anything else answers 404 like a
 * missing line.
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
