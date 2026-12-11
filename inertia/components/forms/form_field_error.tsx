import { CircleAlertIcon } from 'lucide-react'
import { FieldError } from '~/components/ui/field'

/*
 * A field's error messages (docs/08 §7.1): each one in text after an alert
 * icon, so an error is never shown by colour alone (SC 1.4.1). It renders
 * nothing without a message, so its `id` is in the page only while the
 * field's `aria-describedby` names it. Every form uses this instead of the
 * bare `FieldError` primitive (T-UI-057).
 */
export function FormFieldError({ id, messages }: { id: string; messages: readonly string[] }) {
  const unique = [...new Set(messages)]
  if (unique.length === 0) return null
  return (
    <FieldError id={id}>
      {unique.length === 1 ? (
        <ErrorLine message={unique[0]} />
      ) : (
        <ul className="flex flex-col gap-1">
          {unique.map((message) => (
            <li key={message}>
              <ErrorLine message={message} />
            </li>
          ))}
        </ul>
      )}
    </FieldError>
  )
}

function ErrorLine({ message }: { message: string }) {
  return (
    <span className="flex items-start gap-1.5">
      <CircleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <span>{message}</span>
    </span>
  )
}
