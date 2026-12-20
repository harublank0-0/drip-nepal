import { t } from '~/lib/chat_text'
import { Button } from '~/components/ui/button'
import { ErrorMessage } from '~/components/forms/form_field_error'

/*
 * A notice above a button of chat (docs/08 §3.1 "Notices are announced"): a `role="alert"`, in text
 * after an icon, so it is read out when it comes. "Signed in meanwhile" also offers "Reload the
 * page", which is the way on. The guest's steps and the close of the chats use it in the window's
 * chunk, and the two pages of chat's emails (`storefront/chat_link`, `chat_emails`) use it too, so
 * it has a file of its own and brings none of the steps' modules with it.
 */
export function FailureAlert({ message, reload = false }: { message: string; reload?: boolean }) {
  return (
    <div role="alert" className="text-destructive space-y-2 text-sm">
      <ErrorMessage message={message} />
      {reload ? (
        <Button
          type="button"
          variant="outline"
          className="min-h-11"
          onClick={() => window.location.reload()}
        >
          {t('chat.guest.reload')}
        </Button>
      ) : null}
    </div>
  )
}
