import { Head, usePage } from '@inertiajs/react'
import { Link } from '@adonisjs/inertia/react'
import type { CustomerConversation } from '@shared/ui/chat_thread'
import { emptyList } from '@shared/ui/empty_list'
import type { InertiaProps } from '~/types'
import { t } from '~/lib/chat_text'
import { TOUCH_BUTTON } from '~/lib/forms'
import { useListRefresh } from '~/hooks/use_list_refresh'
import { Button } from '~/components/ui/button'
import { EmptyState } from '~/components/common/empty_state'
import { ConversationList } from '~/components/chat/conversation_list'
import { ListPages } from '~/components/chat/list_pages'
import { UnconfirmedEmail } from '~/components/chat/unconfirmed_email'

/*
 * `/messages` (docs/08 §2.4 `account/messages`, §3.1 "Chat"; 02 J-21 step 8; chat part C2),
 * rendered in the browser in the account layout for a signed-in customer, with encrypted history;
 * a visitor without an account gets the guest's page on the same route (`storefront/messages`).
 * Its props are one cursor page of `listMyConversations` (`conversations`, each what the operation
 * answers) and the next page's cursor (`next_cursor`, null on the last page), from
 * app/controllers/storefront/messaging/messages_controller.ts. With `chat_enabled` off the page is
 * the 404 page.
 *
 * - The heading takes focus after a visit (`tabIndex={-1}`; the layout's `useHeadingFocus`, 08
 *   §9.1).
 * - A conversation opens in the chat window over the list (`ConversationList`, one `ChatLauncher`
 *   for each row); focus comes back to its row when the window closes.
 * - The page follows no live channel: it reads its props again when its tab is shown again and
 *   when a chat window closes (`useListRefresh`), so a long list costs no `live_ip` point and the
 *   account tab's dot follows (docs/09 §13.12 rule 1).
 * - No conversation: "No messages yet" and a link to the shop (02 J-21 "Empty" row); a later page
 *   whose conversations have moved says that instead (08 §8.2, T-UI-093).
 * - While the shared `user.email_verified` is false, the line about guest chats that wait for a
 *   confirmed email, under the introduction or in the empty state (docs/08 §2.4; chat part C3).
 *   It looks nothing up and shows to every such customer.
 * - Cursors go forward only (08 §7.2), as on the order list: "Older conversations" opens the next
 *   page (`?cursor=`), and a later page offers "Newest conversations" back to the first. A read
 *   again keeps the page in the URL, so it never drops the page shown.
 */
type Props = InertiaProps<{
  conversations: CustomerConversation[]
  next_cursor: string | null
}>

export default function AccountMessages({ conversations, next_cursor: next, user }: Props) {
  const onLaterPage = usePage().url.includes('cursor=')
  const unconfirmed = user !== null && !user.email_verified
  const refresh = useListRefresh()
  const empty = emptyList({ laterPage: onLaterPage, filtered: false })
  return (
    <>
      <Head title={t('chat.list.title')} />
      <div className="max-w-2xl space-y-6">
        <header className="space-y-2">
          <h1
            tabIndex={-1}
            className="font-display text-3xl leading-tight font-semibold tracking-tight break-words outline-none md:text-4xl"
          >
            {t('chat.list.heading')}
          </h1>
          {conversations.length > 0 ? (
            <p className="text-muted-foreground">{t('chat.list.intro')}</p>
          ) : null}
          {conversations.length > 0 && unconfirmed ? <UnconfirmedEmail /> : null}
        </header>
        {conversations.length === 0 && empty === 'later_page' ? (
          // The way back is under it (`ListPages`).
          <EmptyState
            display
            heading={t('chat.list.later_heading')}
            body={t('chat.list.later_body')}
          />
        ) : conversations.length === 0 ? (
          <EmptyState
            display
            heading={t('chat.list.empty_heading')}
            body={t('chat.list.empty_body')}
          >
            {unconfirmed ? <UnconfirmedEmail className="justify-center" /> : null}
            <Button asChild className={TOUCH_BUTTON}>
              <Link href="/">{t('chat.list.empty_action')}</Link>
            </Button>
          </EmptyState>
        ) : (
          <ConversationList
            conversations={conversations}
            onOpenChange={(open) => refresh.windowChanged(open)}
          />
        )}
        <ListPages next={next} onLaterPage={onLaterPage} />
      </div>
    </>
  )
}
