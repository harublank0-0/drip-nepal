import { useState } from 'react'
import { EyeIcon, EyeOffIcon } from 'lucide-react'
import { Field, FieldDescription, FieldLabel } from '~/components/ui/field'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '~/components/ui/input-group'
import { t } from '~/lib/i18n'
import { useControlSize } from '~/components/forms/control_size'
import { FormFieldError } from '~/components/forms/form_field_error'
import { cn } from '~/lib/utils'

/*
 * A labelled password input with a show and hide button (docs/08 §3.1
 * "Sign up, log in": show password; §9.3 SC 3.3.8). Paste is never blocked,
 * and `autoComplete` names the password for password managers
 * (`new-password` on sign-up and reset, `current-password` on sign-in). The
 * button is an eye, open or struck through, and names what it does ("Show
 * password"). Help text and errors are joined in
 * `aria-describedby`, as in `TextField`.
 */
export function PasswordField({
  id,
  label,
  value,
  onChange,
  onBlur,
  errors,
  description,
  autoComplete,
}: {
  id: string
  label: string
  value: string
  onChange: (value: string) => void
  onBlur: () => void
  errors: unknown[]
  description?: string
  autoComplete: 'new-password' | 'current-password'
}) {
  const [shown, setShown] = useState(false)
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
      <InputGroup className={size.box}>
        <InputGroupInput
          id={id}
          name={id}
          type={shown ? 'text' : 'password'}
          value={value}
          autoComplete={autoComplete}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          className={cn('h-full', size.text)}
          aria-invalid={messages.length > 0 || undefined}
          aria-describedby={describedBy || undefined}
          onChange={(event) => onChange(event.target.value)}
          onBlur={onBlur}
        />
        <InputGroupAddon align="inline-end">
          {/* 36 px square; the default `xs` is 24 px (08 §6.4). */}
          <InputGroupButton
            size="sm"
            className="size-9 p-0"
            aria-label={shown ? t('common.form.hide_password') : t('common.form.show_password')}
            aria-controls={id}
            onClick={() => setShown((current) => !current)}
          >
            {shown ? (
              <EyeOffIcon aria-hidden="true" className="size-[1.125rem]" />
            ) : (
              <EyeIcon aria-hidden="true" className="size-[1.125rem]" />
            )}
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
      {description && <FieldDescription id={`${id}-help`}>{description}</FieldDescription>}
      <FormFieldError id={`${id}-error`} messages={messages} />
    </Field>
  )
}
