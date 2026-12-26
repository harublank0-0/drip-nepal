import type { HTMLAttributes, HTMLInputTypeAttribute } from 'react'
import { Field, FieldDescription, FieldLabel } from '~/components/ui/field'
import { Input } from '~/components/ui/input'
import { cn } from '~/lib/utils'
import { useControlSize } from '~/components/forms/control_size'
import { FormFieldError } from '~/components/forms/form_field_error'

/*
 * A labelled text input (docs/08 §7.1): the label's `htmlFor` matches the
 * input, and the help text and the errors are joined in
 * `aria-describedby`. `errors` are TanStack Form's field errors, client and
 * server alike. `inputMode` picks the phone keyboard (docs/08 §6.5): a
 * rupee amount takes `decimal`, a count of days `numeric`. `autoCapitalize`
 * and `spellCheck` are for a code typed as printed, such as an order number:
 * capitals on the phone keyboard and no spelling marks.
 */
export function TextField({
  id,
  label,
  value,
  onChange,
  onBlur,
  errors,
  description,
  type = 'text',
  autoComplete,
  placeholder,
  inputMode,
  autoCapitalize,
  spellCheck,
}: {
  id: string
  label: string
  value: string
  onChange: (value: string) => void
  onBlur: () => void
  errors: unknown[]
  description?: string
  type?: HTMLInputTypeAttribute
  autoComplete?: string
  // An example of the value, never the only place a rule is said.
  placeholder?: string
  inputMode?: HTMLAttributes<HTMLInputElement>['inputMode']
  autoCapitalize?: HTMLAttributes<HTMLInputElement>['autoCapitalize']
  spellCheck?: boolean
}) {
  const size = useControlSize()
  const messages = errors.filter((error): error is string => typeof error === 'string')
  const describedBy = [
    description ? `${id}-help` : null,
    messages.length > 0 ? `${id}-error` : null,
  ]
    .filter(Boolean)
    .join(' ')
  return (
    <Field data-invalid={messages.length > 0 || undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input
        id={id}
        name={id}
        type={type}
        value={value}
        autoComplete={autoComplete}
        placeholder={placeholder}
        inputMode={inputMode}
        autoCapitalize={autoCapitalize}
        spellCheck={spellCheck}
        className={cn(size.box, size.text)}
        aria-invalid={messages.length > 0 || undefined}
        aria-describedby={describedBy || undefined}
        onChange={(event) => onChange(event.target.value)}
        onBlur={onBlur}
      />
      {description && <FieldDescription id={`${id}-help`}>{description}</FieldDescription>}
      <FormFieldError id={`${id}-error`} messages={messages} />
    </Field>
  )
}
