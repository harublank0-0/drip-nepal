import type { ComponentProps } from 'react'
import { usePage } from '@inertiajs/react'
import { Link } from '@adonisjs/inertia/react'
import { ShoppingBagIcon } from 'lucide-react'
import type { Data } from '@generated/data'
import { memberRoutesOpen } from '@shared/ui/shop_access'
import { t } from '~/lib/i18n'
import { CategoryMenu, type CurrentPage } from '~/components/common/category_menu'
import { MobileMenu } from '~/components/common/mobile_menu'
import { NewRepliesDot } from '~/components/common/new_replies_dot'
import { SignOutButton } from '~/components/common/sign_out_button'
import { Wordmark } from '~/components/common/wordmark'
import { SearchModal } from '~/components/search/search_modal'
import { ThemeMenu } from '~/components/common/theme_menu'
import { useOverHero } from '~/hooks/use_over_hero'
import { cn } from '~/lib/utils'

/*
 * The storefront header (docs/08 §2.7, §1.1; R1-S part 3d-iii-b; redesign 2):
 * one 64 px row on a solid white bar that sticks to the top (no blur, no
 * shadow), in a three-column grid so the brand is centred whatever the sides
 * hold. The DOM order is the visual order: on the left the main navigation
 * (from `lg`: Men and Women, each with a chevron button opening its
 * categories, `CategoryMenu`) or, on phones, the menu button of `MobileMenu`;
 * in the centre the wordmark, a link home named "DripNepal" once for screen
 * readers (the letters are decoration); on the right the search, the account
 * and the cart. The account part is the one the public pages had (M1 part 6a,
 * R1-S part 1a): "Your shop" for a member whose shop opens, "Your account" and
 * "Sign out" for a signed-in user, "Sign in" otherwise; it is a row from `lg`
 * and sits in the phone menu below. These are links in a navigation list, so
 * they underline on hover only (08 §1.3). Last comes the cart link to `/cart`
 * with the count of the shared prop `cart_count` (R1-S part 4c, RF-28,
 * AC-J03-07): at every width, phones included, in a 44 px box on phones and 40
 * px from `lg` (08 §6.4), the count a crimson badge capped at "99+", and its
 * accessible name carries the count ("Cart, 3 items"), so the badge is hidden
 * from screen readers. The count is the server's: a visit reads it and the
 * product page's "Add to cart" updates it from the answer.
 *
 * Chat (chat part C2, docs/09 §13.12 rule 12): a signed-in customer with a conversation
 * (`chat.has_conversations`, false while chat is off) has "Messages", a link to `/messages`, among
 * the account links, before "Your account", so it is in the row from `lg` and in the phone menu. A
 * guest browser with a conversation has the same link, before "Sign in" (chat part C3). While a
 * shop message is unread (`chat.unread` above 0) the link carries a red dot and its name says
 * "Messages, new replies", and the phone's menu button carries the dot and is named "Menu, new
 * replies". One condition decides all three, `chat.has_conversations`: the dot and the longer names
 * show only where the link does, so the menu button never points to a menu that holds no link. All
 * of it comes from the shared prop, so the server HTML and the first browser render agree.
 *
 * The category menus are native `<details>` disclosures, the phone menu and the
 * search native modal `<dialog>`s: no overlay library is in a storefront page's
 * first JavaScript (08 §10.1), the entries are in the server HTML, and the
 * browser supplies Escape, the focus trap and the return of focus.
 *
 * On the home page the row lies over the hero's photos, transparent with white
 * text (`data-over-hero`, the `over-hero:` variant of `app.css`), and turns
 * solid once they scroll away (`useOverHero`). While checkout is paused the
 * banner sits under the header, so it stays solid.
 */
const ACCOUNT_LINK =
  'rounded-sm text-sm font-medium underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50'
const SHEET_ACCOUNT_LINK = `flex min-h-11 items-center ${ACCOUNT_LINK}`
// The badge is 16 px wide for one digit; more than two would not fit it.
const COUNT_CAP = 99

export function StorefrontHeader() {
  const { props, url, component } = usePage<Data.SharedProps>()
  const { user, seller_shops: shops, cart_count: cartCount, chat } = props
  const onHero = component === 'storefront/home' && props.checkout.enabled
  const over = useOverHero(onHero)
  const here = url.split('?')[0]
  const current: CurrentPage = (path) => (path === here ? 'page' : undefined)
  // Only a shop whose overview opens for this user (docs/07 §4.4) gets the link.
  const shop = shops?.find((candidate) => memberRoutesOpen(candidate.status, candidate.role))
  const countLabel = cartCount > COUNT_CAP ? `${COUNT_CAP}+` : String(cartCount)
  // The dot and the longer names need an unread answer, nothing at 0 or without a count, and the
  // link they point to: a customer or a guest with a conversation.
  const newReplies = chat.has_conversations && chat.unread !== null && chat.unread > 0

  // The account links, for the row from `lg` and for the phone menu.
  const accountLinks = (linkClass: string, signOut: ComponentProps<typeof SignOutButton> = {}) => {
    // The same link for a signed-in customer and for a guest browser: it opens the page that is theirs.
    const messages = chat.has_conversations ? (
      <Link
        href="/messages"
        aria-label={newReplies ? t('common.chat.messages_new') : undefined}
        className={linkClass}
      >
        {t('common.chat.messages')}
        {newReplies ? <NewRepliesDot className="ms-1.5 inline-block align-middle" /> : null}
      </Link>
    ) : null
    return user ? (
      <>
        {shop && (
          <Link route="seller.overview" routeParams={{ shopSlug: shop.slug }} className={linkClass}>
            {t('common.account.shop_link')}
          </Link>
        )}
        {messages}
        <Link route="account.overview" className={linkClass}>
          {t('common.account.link')}
        </Link>
        <SignOutButton {...signOut} />
      </>
    ) : (
      <>
        {messages}
        <Link route="login" className={linkClass}>
          {t('storefront.header.sign_in')}
        </Link>
      </>
    )
  }

  return (
    <header
      data-sticky-header
      data-over-hero={over ? '' : undefined}
      className={cn(
        'sticky top-0 z-40 border-b',
        // The hero starts under the header, whether or not the header is solid yet.
        onHero && '-mb-[calc(var(--header-h)+1px)] [@media(scripting:none)]:relative',
        over
          ? 'border-transparent bg-linear-to-b from-black/70 to-transparent bg-origin-border text-white forced-colors:bg-[Canvas] forced-colors:bg-none'
          : 'bg-background'
      )}
    >
      <div className="mx-auto grid h-16 max-w-7xl grid-cols-[1fr_auto_1fr] items-center gap-2 px-4 md:px-6 lg:px-8">
        <div className="flex items-center">
          <MobileMenu
            current={current}
            account={accountLinks(SHEET_ACCOUNT_LINK)}
            newReplies={newReplies}
          />
          <CategoryMenu current={current} />
        </div>
        <Link
          href="/"
          className="text-foreground over-hero:text-white over-hero:focus-visible:ring-white focus-visible:ring-ring/50 justify-self-center rounded-sm outline-none focus-visible:ring-3"
        >
          <Wordmark className="text-2xl leading-none md:text-[1.75rem]" />
          <span className="sr-only">{t('common.brand')}</span>
        </Link>
        <div className="flex items-center justify-end gap-1 lg:gap-3">
          <SearchModal />
          {/* From `lg`; below it the theme is chosen in the phone menu. */}
          <ThemeMenu className="hidden lg:block" />
          <div className="hidden items-center gap-4 lg:flex">
            {accountLinks(cn(ACCOUNT_LINK, 'over-hero:focus-visible:ring-white'), {
              variant: 'ghost',
              buttonClassName:
                'over-hero:hover:bg-white/15 over-hero:hover:text-white over-hero:focus-visible:ring-white',
            })}
          </div>
          <Link
            href="/cart"
            aria-current={current('/cart')}
            className="hover:bg-muted over-hero:hover:bg-white/15 over-hero:focus-visible:ring-white focus-visible:ring-ring/50 relative inline-flex size-11 items-center justify-center rounded-sm outline-none focus-visible:ring-3 lg:size-10"
          >
            <ShoppingBagIcon aria-hidden="true" className="size-5" />
            {cartCount > 0 ? (
              <span
                aria-hidden="true"
                className="bg-primary text-primary-foreground absolute top-1 right-1 h-4 min-w-4 rounded-full px-1 text-center text-[0.6875rem] leading-4 font-semibold tabular-nums"
              >
                {countLabel}
              </span>
            ) : null}
            <span className="sr-only">
              {t('storefront.header.cart_items', { count: cartCount })}
            </span>
          </Link>
        </div>
      </div>
    </header>
  )
}
