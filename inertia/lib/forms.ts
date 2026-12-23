import type { AnyFieldApi, AnyFormApi } from '@tanstack/react-form'
import type { Problem, ProblemItem } from '@shared/api/problem'
import { splitServerErrors } from '@shared/api/problem'
import { typedSince } from '@shared/ui/typed_since'
import { t } from '~/lib/i18n'

/*
 * Server errors into a TanStack form (docs/08 §7.1, docs/09 §13.5): each
 * known field's messages go into its `errorMap.onServer`, which the form
 * clears on the field's next change or blur; the rest is returned for the
 * error summary.
 */
export function messageFor(item: ProblemItem) {
  const key = `errors.field.${item.code}` as Parameters<typeof t>[0]
  const text = t(key)
  return text === key ? item.message : text
}

export function applyServerErrors(form: AnyFormApi, problem: Problem, known: ReadonlySet<string>) {
  const { fields, formLevel } = splitServerErrors(problem, known, messageFor)
  for (const [path, messages] of fields) {
    form.setFieldMeta(path, (prev) => ({
      ...prev,
      errorMap: { ...prev.errorMap, onServer: messages.join(' ') },
    }))
  }
  return formLevel
}

/*
 * One message into each named field's `errorMap.onServer`, as `applyServerErrors` does for a
 * problem: the form clears it on the field's next change or blur. For answers whose words the
 * form chooses itself (the guest's chat steps, docs/08 §3.1) and for a check the server did not
 * make.
 */
export function showServerErrors(form: AnyFormApi, messages: Record<string, string>) {
  for (const [path, message] of Object.entries(messages)) {
    form.setFieldMeta(path, (prev) => ({
      ...prev,
      errorMap: { ...prev.errorMap, onServer: message },
    }))
  }
}

/*
 * Restarts a form from the record a save of `sent` answered, and keeps what was typed while it
 * was on its way, still to be saved (docs/08 §7.1; `typedSince`, T-UI-086).
 */
export function restartAfterSave<Values extends object>(
  form: { state: { values: Values }; reset: (values: Values) => void },
  sent: Values,
  saved: Values
) {
  const now = form.state.values
  form.reset(saved)
  for (const member of typedSince(sent, now)) {
    ;(form as unknown as AnyFormApi).setFieldValue(member as string, now[member], {
      dontValidate: true,
    })
  }
}

/*
 * A field's change handler (docs/08 §7.1): once the field shows a blur error,
 * it is checked again as the user types, so a fixed value clears its message
 * before the next click. A message that only cleared on blur would vanish as
 * the pointer presses the submit button, move the button, and swallow the
 * click. No message appears while the user types the first time.
 */
export function changeAndRecheck(field: AnyFieldApi, value: unknown) {
  field.handleChange(value)
  if (field.state.meta.errorMap.onBlur) void field.validate('blur')
}

/*
 * A submit button while its request runs: `aria-disabled`, not `disabled`, so it
 * keeps focus (08 §7.1), dimmed like a disabled one; the `ui/button` copy styles
 * only `disabled`.
 */
export const PENDING_BUTTON = 'aria-disabled:cursor-progress aria-disabled:opacity-50'

/*
 * The `touch` size of 08 §6.4 for a customer page's buttons: 44 px high, 16 px
 * text and room on both sides of the label. A class the page passes, not an
 * edit to `ui/button`, whose default is 32 px (08 §12.1).
 */
export const TOUCH_BUTTON = 'h-11 px-6 text-base'

// A muted fill, not half opacity, so the words stay readable while the button waits:
// for a choice, a request or a rate limit (the pair of T-UI-003). Forced colours
// replace the fill, so there the words and edge take the system's grey.
export const LOOK_DISABLED =
  'aria-disabled:cursor-not-allowed aria-disabled:border-input aria-disabled:bg-muted aria-disabled:text-muted-foreground aria-disabled:hover:bg-muted forced-colors:aria-disabled:border-[GrayText] forced-colors:aria-disabled:text-[GrayText]'

/*
 * A dashboard form's save row, stuck to the bottom of the scrolling pane while
 * its form is in view (docs/08 §6.3); the pane's `scroll-padding-bottom` keeps
 * a focused field above it (SC 2.4.11).
 */
export const SAVE_BAR = 'bg-background sticky -bottom-4 z-30 border-t py-3 md:-bottom-6'
