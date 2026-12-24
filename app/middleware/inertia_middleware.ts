import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import BaseInertiaMiddleware from '@adonisjs/inertia/inertia_middleware'
import { appUrl, mediaPublicUrl, support } from '#config/storefront'
import { chatSurface, encryptsHistory, readsCartCount, showsAccountEmail } from '#config/inertia'
import { readCartOwner } from '#controllers/support/cart_cookie'
import { chatCustomer } from '#controllers/support/chat_customer'
import { parseTheme, THEME_COOKIE } from '#shared/ui/theme'
import { cartItemCount } from '#modules/cart/queries'
import { staffPermissions } from '#modules/identity/staff'
import {
  customerChatSummary,
  shopInboxChannel,
  shopUnreadConversations,
} from '#modules/messaging/queries'
import { chatEnabled, checkoutStatus } from '#modules/platform/settings'
import { shopGateAllows, shopMay } from '#modules/shops/permissions'
import { shopsOfUser } from '#modules/shops/queries'
import { currentShopJson, myShopJson } from '#transformers/seller/seller_context_transformer'
import { storeHeaderJson } from '#transformers/shops/public_shop_transformer'

/*
 * The `seller_shops` rows of a signed-in user. Status pages render through
 * share() too, and a 500 page may report the database's own failure, so a
 * failed read leaves the prop null instead of failing that page as well.
 * The failure is logged with the error's class and, for a database error,
 * its SQLSTATE code, never its message, which can quote values.
 */
export async function sellerShopsOf(logger: HttpContext['logger'], userId: string) {
  try {
    const shops = await shopsOfUser(userId)
    return shops.map(myShopJson)
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code
    logger.error(
      {
        event: 'inertia.seller_shops_failed',
        error_class: error instanceof Error ? error.constructor.name : typeof error,
        sql_state: typeof code === 'string' ? code : null,
      },
      'seller_shops could not be read'
    )
    return null
  }
}

/*
 * The kill switch as `SiteBanner` reads it (docs/08 §2.7; 01 FR-ADM-010,
 * AC-FR-ADM-010-1; R1-S part 4b): `enabled`, and the banner text, or null
 * when the setting is empty (the component then shows the catalog's default
 * message). `checkoutStatus` serves it from a 30-second cache in this
 * process. Error pages render through share() as well, and their cause may
 * be the database, so it never throws: a failed read answers with the last
 * status read, or "enabled, no banner" when there is none, and logs the
 * failure once per 5-second retry window (`checkoutStatus`).
 */
export async function checkoutProp() {
  const status = await checkoutStatus()
  return { enabled: status.enabled, banner: status.banner === '' ? null : status.banner }
}

/*
 * The units in the caller's active cart, for the storefront header's cart
 * link (docs/08 §2.7, RF-28; 02 AC-J03-07; R1-S part 4c): the signed-in
 * user's cart, else the guest cookie's, and on a page of a store of its own
 * their cart in that store (`readCartOwner`, store part S3b). One small query, and only for pages
 * that can show the header (`readsCartCount`: not the seller and admin
 * pages, where it is 0). It never creates a cart, sets a cookie or reads
 * the merge notices the sign-in left in the session (`getCart` and the cart
 * page show those once). A guest without a well-formed cookie is 0 without a
 * query. Error pages render through share() as well, so a failed read gives
 * 0 and is logged with the error's class and SQLSTATE code only, as
 * `sellerShopsOf` does.
 */
export async function cartCountProp(ctx: HttpContext): Promise<number> {
  if (!readsCartCount(ctx.request.url())) return 0
  const owner = readCartOwner(ctx)
  if (!owner) return 0
  try {
    return await cartItemCount(owner)
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code
    ctx.logger.error(
      {
        event: 'inertia.cart_count_failed',
        error_class: error instanceof Error ? error.constructor.name : typeof error,
        sql_state: typeof code === 'string' ? code : null,
      },
      'cart_count could not be read'
    )
    return 0
  }
}

/*
 * The shared `chat` prop (docs/09 §13.12 rule 12; chat parts C2 and C3; `T-SHOP-016`, `T-SHOP-017`):
 * `enabled` is the chat switch as pages read it (`chatEnabled`, its 30-second cache, which never
 * throws), and the three counts the layouts show:
 * - `unread` and `has_conversations`, on storefront and account pages for a customer of chat, a
 *   signed-in user or, with no signed-in user, the guest browser that the `dn_chat` cookie names
 *   (`chatCustomer`): how many of their conversations hold a shop message newer than their read
 *   mark, and whether they have one at all, which shows the Messages entry (`customerChatSummary`,
 *   the caller's own). The prop never says that the customer is a guest;
 * - `shop_unread`, on seller pages for a member holding `shop.messages.reply` whose shop's status
 *   opens `messages_view`: how many of the shop's conversations hold a customer message newer
 *   than the shop's read mark or are marked as unread by a member (`shopUnreadConversations`, in
 *   the shop `seller_context` resolved);
 * - `shop_channel`, exactly where `shop_unread` is a number: the name of the shop's inbox channel
 *   (`shopInboxChannel`, `chat/shops/{shopId}`), which the seller layout follows. No seller prop
 *   holds the shop's ID, and the browser never builds the name.
 * Everything else is `null` (`false` for `has_conversations`): a visitor who is neither, the other
 * kind of page, a member without the permission or a shop whose status closes the page, and the
 * admin pages. A render makes one query at most, or two for a guest with a well-formed cookie (the
 * browser's row, then, when there is one, the counts), and none for a visitor without one, on
 * seller pages for a member without the count, on admin pages and while chat is off.
 *
 * A page can render before `silent_auth` has looked for the user: the 404 page of an unknown URL
 * and the page of a request refused earlier in the stack have no `auth` at all, since it is made
 * right before `silent_auth` runs (`start/kernel.ts`). The browser of a signed-in person is then
 * not known to be a guest's, and its `dn_chat` cookie, if it has one, is not read: the prop is
 * empty. The signal is `auth.authenticationAttempted`, which the auth library sets when
 * `silent_auth` starts, before it loads the user, so it is true whether or not a user is found,
 * and says that the look has begun.
 * One case is left: when loading the user fails and the reads that follow succeed, the error page
 * renders with the flag set and no user, and counts the chats of a `dn_chat` cookie that the
 * browser holds, as a guest's (numbers only, never a name or a message). `logIn` clears the cookie
 * and deletes the browser's row, so a person who has signed in counts nothing, but for the
 * residuals of docs/07 §3.2 "Cleared at sign-in" ("Two residuals": a failed delete, and a start or
 * a request for a code that is handled late) and a sign-in that does not go through `logIn`, the
 * development one (07 §3.13).
 *
 * Error pages render through share() as well, and their cause may be the database, so a failed
 * read serves `enabled` with no counts and logs `inertia.chat_failed` with the error's class and
 * nothing else: a message can quote a value, and a line about chat never carries a name, an
 * address or an ID.
 */
export type ChatProp = {
  enabled: boolean
  unread: number | null
  has_conversations: boolean
  shop_unread: number | null
  shop_channel: string | null
}

export async function chatProp(ctx: HttpContext): Promise<ChatProp> {
  const enabled = await chatEnabled()
  const none: ChatProp = {
    enabled,
    unread: null,
    has_conversations: false,
    shop_unread: null,
    shop_channel: null,
  }
  if (!enabled) return none
  const surface = chatSurface(ctx.request.url())
  if (surface === 'admin') return none
  const { auth, shop } = ctx as Partial<HttpContext>
  try {
    if (surface === 'seller') {
      if (!shop || !shopMay(shop.actor, 'shop.messages.reply')) return none
      if (!shopGateAllows(shop, 'messages_view')) return none
      return {
        ...none,
        shop_unread: await shopUnreadConversations(shop.id),
        shop_channel: shopInboxChannel(shop.id),
      }
    }
    // Nobody has looked for the user yet, so a signed-in person's browser must not pass for a guest's.
    if (!auth?.authenticationAttempted) return none
    const customer = await chatCustomer(ctx)
    if (!customer) return none
    const summary = await customerChatSummary(customer)
    return { ...none, unread: summary.unread, has_conversations: summary.total > 0 }
  } catch (error) {
    ctx.logger.error(
      {
        event: 'inertia.chat_failed',
        error_class: error instanceof Error ? error.constructor.name : typeof error,
      },
      'the chat counts could not be read'
    )
    return none
  }
}

export default class InertiaMiddleware extends BaseInertiaMiddleware {
  async share(ctx: HttpContext) {
    /**
     * The share method is called everytime an Inertia page is rendered. In
     * certain cases, a page may get rendered before the session middleware
     * or the auth middleware are executed. For example: During a 404 request.
     *
     * In that case, we must always assume that HttpContext is not fully hydrated
     * with all the properties
     */
    const { session, auth, staff, shop, store } = ctx as Partial<HttpContext>

    /*
     * The history backstop of docs/07 §3.11 (T-SEC-043): every page
     * rendered without a signed-in user, `/login` included, clears the
     * browser's Inertia history, so a logout the client did not start (a
     * forced logout, a session revoked elsewhere) leaves no encrypted page
     * readable through Back. Harmless for guests, whose pages are not
     * encrypted except the checkout pages (`/checkout`, R1-S part 4g), the
     * tracking pages and the Messages page (`/track`, `/messages`, chat part
     * C3): a new key at each of their renders only makes Back read such a page
     * from the server again, which it does anyway, since they are never
     * stored.
     * share() runs while the page object is built, before the
     * adapter reads the flag. Adapter 5 also puts `inertia.clear_history`
     * in the session, which the same render pulls again; the session store
     * sees that nothing changed and does not write the row for it (docs/07
     * §3.1). A status page rendered before `silent_auth`
     * knew the user (a request refused earlier in the stack) counts too; for
     * a signed-in user that costs only a reload of encrypted history entries.
     */
    if (!auth?.user) ctx.inertia.clearHistory()

    /**
     * Fetching the first error from the flash messages
     */
    const error = session?.flashMessages.get('error') as string
    const success = session?.flashMessages.get('success') as string

    /**
     * Data shared with all Inertia pages. The v1 store's account, shop and
     * cart props left with the v1 code on the E4 baseline branch; the
     * surfaces rebuilt in M1 to M4 add theirs (docs/08 §2).
     */
    return {
      errors: ctx.inertia.always(this.getValidationErrors(ctx)),
      flash: ctx.inertia.always({
        error,
        success,
      }),
      /*
       * How customers reach the store, and the site's public address for
       * social previews (config/storefront.ts).
       */
      support,
      appUrl,
      /*
       * The theme from the `dn_theme` cookie (docs/08 §1.2, docs/09 §13.10):
       * the root view writes its class on <html>, and ThemeProvider starts
       * from it, so the server markup and the first client render agree.
       */
      theme: parseTheme(ctx.request.plainCookie(THEME_COOKIE, { encoded: false })),
      /*
       * The signed-in user, or null (docs/09 §4.2): enough for the account
       * menu, nothing more. `email_verified` is whether `email_verified_at`
       * is set, for the line about guest chats that wait for it (docs/08
       * §2.4, chat part C3); it says nothing of any chat.
       */
      user: auth?.user
        ? {
            id: auth.user.id,
            // Only for the pages that show it (config/inertia.ts); null elsewhere.
            email: showsAccountEmail(ctx.request.url()) ? auth.user.email : null,
            email_verified: auth.user.emailVerifiedAt !== null,
          }
        : null,
      /*
       * On admin pages, the staff member's role and the permissions it
       * grants (docs/09 §13.7, proposed `current_staff`), so the sidebar
       * hides what the role cannot use; null elsewhere. The UI hides, the
       * server decides (docs/08 §11.6). `platformStaff` sets `ctx.staff`
       * before the page renders.
       */
      current_staff: staff ? { role: staff.role, permissions: staffPermissions(staff.role) } : null,
      /*
       * For a signed-in user, the shops they own or are an active member
       * of (docs/03 §6.3; the rows of `listMyShops`): the seller layout's
       * shop switcher and the public header's "Your shop" link read it.
       * One small query per render, never a relation load (RF-44); null
       * for a guest, and when the read fails (`sellerShopsOf`).
       */
      seller_shops: auth?.user ? await sellerShopsOf(ctx.logger, auth.user.id) : null,
      /*
       * On seller pages, the shop `seller_context` resolved, with the
       * caller's role and the permissions it holds (docs/09 §13.7), so the
       * sidebar hides what the role cannot use; null elsewhere.
       * `sellerContext` sets `ctx.shop` before the page renders.
       */
      current_shop: shop ? currentShopJson(shop) : null,
      /*
       * The store of its own whose page this is (`store_context`; 01
       * FR-SHOP-016, store part S3b), with what its header shows; null on
       * the marketplace's pages and everywhere else. The layout, every link
       * to a shopping page and the calls of the cart and the checkout
       * follow it (`useStorefront`).
       */
      current_store: store ? storeHeaderJson(store, mediaPublicUrl) : null,
      /*
       * The kill switch (docs/08 §2.7): the storefront layout shows
       * `SiteBanner` below the header while `enabled` is false. Small and
       * public; cached for 30 seconds per process, so a change shows within
       * 60 seconds (AC-FR-ADM-010-1). A failed read serves the last status
       * read, else enabled (`checkoutStatus`).
       */
      checkout: await checkoutProp(),
      /*
       * The units in the caller's cart, for the header's cart link (docs/08
       * §2.7, RF-28): 0 without a cart, and on the seller and admin pages,
       * which do not show the storefront header (`cartCountProp`).
       */
      cart_count: await cartCountProp(ctx),
      /*
       * Chat's switch and the counts its entries show (docs/09 §13.12 rule 12):
       * the header's and the phone menu's Messages entry, the seller sidebar's
       * count and its live connection (`chatProp`).
       */
      chat: await chatProp(ctx),
      // The reference support asks for (docs/08 §8.3).
      request_id: ctx.request.id() ?? null,
    }
  }

  async handle(ctx: HttpContext, next: NextFn) {
    await this.init(ctx)
    // The signed-in surfaces encrypt their history (config/inertia.ts, docs/07 §3.11).
    if (encryptsHistory(ctx.request.url())) ctx.inertia.encryptHistory()

    const output = await next()
    this.dispose(ctx)

    return output
  }
}

declare module '@adonisjs/inertia/types' {
  type MiddlewareSharedProps = InferSharedProps<InertiaMiddleware>
  export interface SharedProps extends MiddlewareSharedProps {}
}
