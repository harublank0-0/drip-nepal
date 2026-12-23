/*
 * What someone typed while their save was on its way (docs/08 §7.1 "One submit in flight";
 * T-UI-086). A form that restarts from the saved record would lose it under the word "Saved", so
 * the form restarts and these members keep what the form holds now, still to be saved. Members
 * are compared whole: a list changed in one place is a changed member. Values are plain data.
 *
 * `together` names members that only mean something with each other ("every district" and the
 * chosen districts): one of them typed in keeps them all, so the form never holds half of a choice.
 */
export function typedSince<Values extends object>(
  sent: Values,
  now: Values,
  together: readonly (readonly (keyof Values)[])[] = []
): (keyof Values)[] {
  const changed = (key: keyof Values) => JSON.stringify(sent[key]) !== JSON.stringify(now[key])
  return (Object.keys(now) as (keyof Values)[]).filter(
    (key) => changed(key) || together.some((group) => group.includes(key) && group.some(changed))
  )
}

/*
 * Restarts a TanStack form from the record a save of `sent` answered, and keeps what was typed
 * while it was on its way, still to be saved (docs/08 §7.1). `together` as for `typedSince`.
 */
export function restartAfterSave<Values extends object>(
  form: { state: { values: Values }; reset: (values: Values) => void },
  sent: Values,
  saved: Values,
  together: readonly (readonly (keyof Values)[])[] = []
) {
  const now = form.state.values
  form.reset(saved)
  // The form's own type names each field; here they are any members of its values.
  const fields = form as unknown as {
    setFieldValue: (name: keyof Values, value: unknown, options: { dontValidate: boolean }) => void
  }
  for (const member of typedSince(sent, now, together)) {
    fields.setFieldValue(member, now[member], { dontValidate: true })
  }
}
