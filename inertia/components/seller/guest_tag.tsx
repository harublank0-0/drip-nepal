import { t } from '~/lib/chat_text'

/*
 * The tag "Guest" beside the name of a customer who typed it without an account (docs/08 §3.1 "Chat",
 * §4.3 `InboxList`, `InboxThread`; 07 §5.2 rule 5; chat part C3): in a row of the list, where it is
 * part of the row's accessible name, and in the open thread's header. Drawn for `customer.is_guest`
 * only; the shop is told that the name is a guest's and nothing else about them.
 */
export function GuestTag() {
  return (
    <span className="text-muted-foreground shrink-0 rounded border px-1 text-[0.625rem]">
      {t('chat.inbox.guest')}
    </span>
  )
}
