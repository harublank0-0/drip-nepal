import { useEffect, useId, useRef, useState } from 'react'
import { router } from '@inertiajs/react'
import { Link } from '@adonisjs/inertia/react'
import { SearchIcon, XIcon } from 'lucide-react'
import { SEARCH_TERM_MAX, SEARCH_TERM_MIN, searchedTerm } from '@shared/ui/listing_url'
import { t } from '~/lib/i18n'
import { forgetRecentSearches, recentSearches, rememberRecentSearch } from '~/lib/recent_searches'
import { useModalDialog } from '~/hooks/use_modal_dialog'
import { useStorefront } from '~/hooks/use_storefront'
import { Button } from '~/components/ui/button'

/*
 * The storefront header's search (docs/08 §2.7, §11.1; R1-S part 3d-iii-b;
 * redesign 2): a button that opens a labelled dialog with one search field, a
 * native modal `<dialog>` (`useModalDialog`) that renders its content only
 * while open. Each opening starts with an empty field and the recent
 * searches as they are now. Enter starts a new search, a plain visit to
 * `/search?q=…` that pushes history (a new query is a new place), and the term
 * joins this browser's recent searches after the visit starts. Under the field
 * the recent searches, latest first, are links to their results, with a button
 * that clears them. A term the server would refuse (under 2 or over 100
 * characters) starts nothing. Escape, the close button, a click on the
 * backdrop, a recent search and a started search close the dialog, and focus
 * returns to the button. Inside a store of its own (store part S3b) it searches that store, on the
 * store's page, and says so; the recent searches are the marketplace's, so none are shown there
 * and none are kept (as `SearchField`).
 */

export function SearchModal() {
  const trigger = useRef<HTMLButtonElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const { ref, open, show, close } = useModalDialog(trigger)
  const { store, paths } = useStorefront()
  const titleId = useId()
  const hintId = useId()
  const [draft, setDraft] = useState('')
  const [recent, setRecent] = useState<string[]>([])

  // After the hook's effect has shown the dialog, the field takes focus (09 §13.9: no `autoFocus`).
  useEffect(() => {
    if (open) field.current?.focus()
  }, [open])

  function openDialog() {
    // Each opening starts empty and shows the list as it is now.
    setDraft('')
    setRecent(store ? [] : recentSearches())
    show()
  }

  function search(term: string) {
    close()
    router.visit(paths.search(term), {
      onStart: () => {
        if (!store) rememberRecentSearch(term)
      },
    })
  }

  const title = store
    ? t('storefront.store.search_label', { shop: store.name })
    : t('storefront.search.dialog_title')

  return (
    <>
      <Button
        ref={trigger}
        type="button"
        variant="ghost"
        size="icon"
        aria-haspopup="dialog"
        className="size-11 lg:size-10 over-hero:hover:bg-white/15 over-hero:hover:text-white over-hero:focus-visible:ring-white"
        onClick={openDialog}
      >
        <SearchIcon aria-hidden="true" className="size-5" />
        <span className="sr-only">{t('storefront.header.search')}</span>
      </Button>
      <dialog
        ref={ref}
        aria-labelledby={titleId}
        aria-describedby={hintId}
        className="bg-background text-foreground open:animate-in open:fade-in-0 mx-auto mt-[12vh] max-h-[76vh] w-[min(32rem,calc(100%-2rem))] overflow-y-auto border p-6 duration-150 backdrop:bg-black/50"
      >
        {open ? (
          <div className="flex flex-col gap-4">
            <div className="flex items-start justify-between gap-4">
              <div className="flex flex-col gap-1.5">
                <h2 id={titleId} className="text-lg leading-none font-semibold">
                  {title}
                </h2>
                <p id={hintId} className="text-muted-foreground text-sm">
                  {t('storefront.search.dialog_hint')}
                </p>
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="-mt-2 -me-2 size-11 shrink-0"
                onClick={close}
              >
                <XIcon aria-hidden="true" className="size-5" />
                <span className="sr-only">{t('storefront.search.close')}</span>
              </Button>
            </div>
            <form
              role="search"
              onSubmit={(event) => {
                event.preventDefault()
                const term = searchedTerm(draft)
                const length = [...term].length
                if (length >= SEARCH_TERM_MIN && length <= SEARCH_TERM_MAX) search(term)
              }}
            >
              <label htmlFor="header-search" className="sr-only">
                {title}
              </label>
              <input
                ref={field}
                id="header-search"
                type="search"
                value={draft}
                maxLength={SEARCH_TERM_MAX}
                autoComplete="off"
                enterKeyHint="search"
                className="border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 dark:bg-input/30 h-11 w-full rounded-md border px-3 text-base outline-none focus-visible:ring-3 md:text-sm"
                onChange={(event) => setDraft(event.target.value)}
              />
            </form>
            {recent.length > 0 ? (
              <section aria-labelledby="recent-searches-heading" className="flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <h3 id="recent-searches-heading" className="text-sm font-medium">
                    {t('storefront.search.recent')}
                  </h3>
                  <Button
                    type="button"
                    variant="link"
                    className="text-link h-auto p-0 text-sm underline underline-offset-4"
                    onClick={() => {
                      forgetRecentSearches()
                      setRecent([])
                    }}
                  >
                    {t('storefront.search.clear_recent')}
                  </Button>
                </div>
                <ul className="flex flex-col">
                  {recent.map((term) => (
                    <li key={term}>
                      <Link
                        href={paths.search(term)}
                        className="hover:bg-muted focus-visible:ring-ring/50 block rounded-md px-2 py-2 text-sm outline-none focus-visible:ring-3"
                        onClick={() => {
                          close()
                          rememberRecentSearch(term)
                        }}
                      >
                        {term}
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </div>
        ) : null}
      </dialog>
    </>
  )
}
