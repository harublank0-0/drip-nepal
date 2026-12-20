import { Link } from '@adonisjs/inertia/react'
import { t } from '~/lib/chat_text'

/*
 * The links between the pages of the Messages list, the account's and the guest's (docs/08 §2.4,
 * §7.2; chat parts C2 and C3). Cursors go forward only, as on the order list: "Older
 * conversations" opens the next page (`?cursor=`), and a later page offers "Newest conversations",
 * back to the first. Nothing when the list is one page.
 */
export function ListPages({ next, onLaterPage }: { next: string | null; onLaterPage: boolean }) {
  if (!next && !onLaterPage) return null
  return (
    <nav className="flex gap-4" aria-label={t('chat.list.pages')}>
      {onLaterPage ? (
        <Link href="/messages" className="text-link underline underline-offset-4">
          {t('chat.list.newest')}
        </Link>
      ) : null}
      {next ? (
        <Link
          href={`/messages?cursor=${encodeURIComponent(next)}`}
          className="text-link underline underline-offset-4"
        >
          {t('chat.list.older')}
        </Link>
      ) : null}
    </nav>
  )
}
