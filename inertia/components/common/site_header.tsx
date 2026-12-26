import { usePage } from '@inertiajs/react'
import { Link } from '@adonisjs/inertia/react'
import type { Data } from '@generated/data'
import { memberRoutesOpen } from '@shared/ui/shop_access'
import { t } from '~/lib/i18n'
import { SignOutButton } from '~/components/common/sign_out_button'
import { ThemeMenu } from '~/components/common/theme_menu'
import { Wordmark } from '~/components/common/wordmark'
import { cn } from '~/lib/utils'

/*
 * The header of the auth and account pages, which the storefront pages
 * replaced with the storefront header of docs/08 §2.7: the brand mark, linking home, and for a signed-in user a link to
 * the account pages (M1 part 6a) and the sign-out button, the account
 * controls until the account menu exists (M1 part 3). A user who owns or
 * works in a shop whose overview opens for them (`memberRoutesOpen`: not
 * `closed`, and only the owner while `pending_review` or `rejected`) also
 * gets "Your shop", to the first such shop's seller overview (R1-S part 1a;
 * the `seller_shops` shared prop, ordered by name), where the seller
 * layout's switcher reaches the others. The brand links `/`,
 * the interim home page until M4's (pages/storefront/home.tsx), as a plain
 * link. The brand is the `Wordmark` of the storefront header (08 §2.7); the
 * account layout passes the width of its content, so both line up. The theme menu
 * (08 §1.2) ends the row for everyone, signed in or not.
 */
export function SiteHeader({
  className,
  brandClassName,
  backToShop = false,
}: {
  className?: string
  // Hides the brand where the page shows it elsewhere (the auth pages' panel).
  brandClassName?: string
  // The auth pages' way back to the shop.
  backToShop?: boolean
}) {
  const { user, seller_shops: shops } = usePage<Data.SharedProps>().props
  // Only a shop whose overview opens for this user (docs/07 §4.4) gets the link.
  const shop = shops?.find((candidate) => memberRoutesOpen(candidate.status, candidate.role))
  return (
    <header
      className={cn(
        'flex flex-wrap items-center justify-between gap-4 px-4 py-4 md:px-6 lg:px-8',
        className
      )}
    >
      <a href="/" className={cn('text-foreground rounded-sm tracking-wider', brandClassName)}>
        <Wordmark className="text-2xl leading-none" />
        <span className="sr-only">{t('common.brand')}</span>
      </a>
      <div className="ms-auto flex flex-wrap items-center gap-3">
        {backToShop && (
          <a
            href="/"
            className="text-muted-foreground hover:text-foreground inline-flex min-h-11 items-center rounded-sm text-sm underline-offset-4 hover:underline"
          >
            {t('common.header.back_to_shop')}
          </a>
        )}
        {user && shop && (
          <Link
            route="seller.overview"
            routeParams={{ shopSlug: shop.slug }}
            className="text-link rounded-sm text-sm underline underline-offset-4"
          >
            {t('common.account.shop_link')}
          </Link>
        )}
        {user && (
          <>
            <Link
              route="account.overview"
              className="text-link rounded-sm text-sm underline underline-offset-4"
            >
              {t('common.account.link')}
            </Link>
            <SignOutButton />
          </>
        )}
        <ThemeMenu />
      </div>
    </header>
  )
}
