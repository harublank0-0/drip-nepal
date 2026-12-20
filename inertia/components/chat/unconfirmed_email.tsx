import { Link } from '@adonisjs/inertia/react'
import { plainClick } from '@shared/ui/chat_thread'
import { t } from '~/lib/chat_text'
import { cn } from '~/lib/utils'

/*
 * "Chatted as a guest with this email before? Those chats come back once you confirm your email.",
 * with the link "Confirm your email" to `/verify-email` (docs/08 §2.4 "Guest chats that wait for a
 * confirmed email"; docs/07 §4.6; chat part C3; T-SHOP-016). A guest's chats join an account only
 * once its email is confirmed, so every signed-in customer whose shared `user.email_verified` is
 * false is told so, in the account's Messages page and in the chat window of a shop they have no
 * chat with. Nothing is looked up, so the line does not say whether chats exist. The window passes
 * `onFollow`, so that a plain click closes it before the visit, as every link in it does; the page
 * uses an Inertia link.
 */
const LINK =
  'text-link inline-flex min-h-11 items-center underline underline-offset-4 focus-visible:outline-ring focus-visible:outline-2 focus-visible:outline-offset-2'

export function UnconfirmedEmail({
  onFollow,
  className,
}: {
  onFollow?: (href: string) => void
  className?: string
}) {
  return (
    <p className={cn('flex flex-wrap items-center gap-x-2 text-sm', className)}>
      {t('chat.guest.unconfirmed')}
      {onFollow ? (
        <a
          href="/verify-email"
          onClick={(event) => {
            if (!plainClick(event)) return
            event.preventDefault()
            onFollow('/verify-email')
          }}
          className={LINK}
        >
          {t('chat.guest.unconfirmed_link')}
        </a>
      ) : (
        <Link href="/verify-email" className={LINK}>
          {t('chat.guest.unconfirmed_link')}
        </Link>
      )}
    </p>
  )
}
