import { useEffect, useId, useRef, type ReactNode } from 'react'
import { Link } from '@adonisjs/inertia/react'
import { MenuIcon, XIcon } from 'lucide-react'
import { t } from '~/lib/i18n'
import { useModalDialog } from '~/hooks/use_modal_dialog'
import { useStorefront } from '~/hooks/use_storefront'
import { AUDIENCES, type CurrentPage } from '~/components/common/category_menu'
import { NewRepliesDot } from '~/components/common/new_replies_dot'
import { ThemeChoice } from '~/components/common/theme_menu'
import { Button } from '~/components/ui/button'

/*
 * The phone menu of the storefront header (docs/08 §2.7, §6.4, §9.1; redesign
 * 2): a menu button and a left sheet that is a native modal `<dialog>`
 * (`useModalDialog`), labelled by its own heading. The dialog's content
 * renders only while it is open, so the server HTML holds the links once, in
 * the desktop navigation. In the sheet come the audience pages with their
 * entries, then `account`, the header's account links (a guest's "Sign in",
 * or a member's shop, account and sign-out), which the desktop header shows in
 * its own row. Escape, the close button, a click on the backdrop and a
 * followed link close it, and focus goes back to the menu button; so does a
 * window that grows past `lg`, where the button is hidden. The button and the
 * sheet's links are 44 px high (08 §6.4); the sign-out button keeps its size. While a customer has
 * an unread answer from a shop (`newReplies`, chat part C2) the button carries a red dot, since
 * the phone header has no room for another icon, and is named "Menu, new replies"; the sheet's
 * "Messages" link, among the account links, carries the dot too, for a guest browser as for a
 * signed-in customer (chat part C3). The header says `newReplies` only where that link shows.
 * Inside a store of its own (store part S3b) the store's three pages stand in place of the
 * audience pages: all its products, its cart and its order tracking.
 */
export function MobileMenu({
  current,
  account,
  newReplies = false,
}: {
  current: CurrentPage
  account: ReactNode
  newReplies?: boolean
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  const { ref, open, show, close } = useModalDialog(trigger)
  const titleId = useId()
  const { store, paths } = useStorefront()

  // The sheet belongs to narrow screens: past `lg` the menu button is hidden, so it closes.
  useEffect(() => {
    if (!open) return
    const wide = window.matchMedia('(min-width: 64rem)')
    const onChange = () => {
      if (wide.matches) close()
    }
    wide.addEventListener('change', onChange)
    return () => wide.removeEventListener('change', onChange)
  }, [open, close])

  return (
    <>
      <Button
        ref={trigger}
        type="button"
        variant="ghost"
        size="icon"
        aria-haspopup="dialog"
        aria-expanded={open}
        className="relative size-11 lg:hidden over-hero:hover:bg-white/15 over-hero:hover:text-white over-hero:focus-visible:ring-white"
        onClick={show}
      >
        <MenuIcon aria-hidden="true" className="size-5" />
        {newReplies ? (
          <NewRepliesDot className="ring-background absolute top-2.5 right-2.5 ring-2" />
        ) : null}
        <span className="sr-only">
          {newReplies ? t('common.chat.menu_new') : t('storefront.header.menu')}
        </span>
      </Button>
      <dialog
        ref={ref}
        aria-labelledby={titleId}
        className="bg-background text-foreground open:animate-in open:fade-in-0 open:slide-in-from-left-10 m-0 h-dvh max-h-none w-80 max-w-[85vw] border-r p-0 duration-200 backdrop:bg-black/50"
      >
        {open ? (
          <div className="flex h-full flex-col">
            <div className="flex shrink-0 items-center justify-between border-b py-1 ps-4 pe-2">
              <h2 id={titleId} className="text-base font-semibold">
                {t('storefront.header.menu')}
              </h2>
              <Button type="button" variant="ghost" size="icon" className="size-11" onClick={close}>
                <XIcon aria-hidden="true" className="size-5" />
                <span className="sr-only">{t('storefront.header.close_menu')}</span>
              </Button>
            </div>
            <div className="flex-1 overflow-y-auto">
              <nav
                aria-label={t('storefront.header.main_nav')}
                className="flex flex-col gap-4 px-4 py-4"
              >
                {store ? (
                  <ul className="flex flex-col">
                    {[
                      { href: paths.products, label: t('storefront.store.all_products') },
                      { href: paths.cart, label: t('storefront.store.cart') },
                      { href: paths.track(), label: t('common.footer.track') },
                    ].map((entry) => (
                      <li key={entry.href}>
                        <Link
                          href={entry.href}
                          aria-current={current(entry.href)}
                          className="flex min-h-11 items-center text-base font-semibold underline-offset-4 aria-[current=page]:underline"
                        >
                          {entry.label}
                        </Link>
                      </li>
                    ))}
                  </ul>
                ) : null}
                {(store ? [] : AUDIENCES).map(({ page, entries }) => (
                  <section key={page.path} className="flex flex-col">
                    <Link
                      href={page.path}
                      aria-current={current(page.path)}
                      className="flex min-h-11 items-center text-base font-semibold underline-offset-4 aria-[current=page]:underline"
                    >
                      {page.label}
                    </Link>
                    <ul className="flex flex-col">
                      {entries.map((entry) => (
                        <li key={entry.path}>
                          <Link
                            href={entry.path}
                            aria-current={current(entry.path)}
                            className="flex min-h-11 items-center text-sm underline-offset-4 aria-[current=page]:underline"
                          >
                            {entry.label}
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </section>
                ))}
              </nav>
              {/* A button here (sign out) closes the sheet first, so a toast it raises shows on the
                  page, not under the backdrop and outside the inert page's live regions. The
                  button's own pending state and a rate-limit notice go with the sheet; a
                  rate-limited sign-out, rare, then shows nothing (accepted). */}
              <div
                className="flex flex-col items-start gap-1 border-t px-4 py-4"
                onClickCapture={(event) => {
                  if (event.target instanceof Element && event.target.closest('button')) close()
                }}
              >
                {account}
              </div>
              {/* The rule is on a wrapper: on the fieldset it would run through the legend. */}
              <div className="border-t px-4 py-4">
                <ThemeChoice />
              </div>
            </div>
          </div>
        ) : null}
      </dialog>
    </>
  )
}
