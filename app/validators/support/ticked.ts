import vine from '@vinejs/vine'

/*
 * A box that must be ticked: `false` is refused with the item code `accepted`.
 * Use it on `vine.boolean({ strict: true })`, as the 18+ confirmation of
 * `signUp` and of a guest's `placeOrder` do (A-26; OD-24).
 */
export const ticked = vine.createRule((value, _options, field) => {
  if (value !== true) field.report('The {{ field }} field must be ticked', 'accepted', field)
})
