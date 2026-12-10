import { CircleAlertIcon } from 'lucide-react'
import type { ValueState } from '@shared/ui/variant_selection'
import { t } from '~/lib/i18n'

/*
 * The product page's option axes (docs/08 §4.3 `VariantPicker`, §9, §11.2;
 * 01 AC-FR-SRCH-004-2; 02 AC-J02-04; R1-S part 3d-ii-b). Each axis is one
 * radio group of native radio inputs drawn as chips: they render and work
 * before JavaScript, Tab enters a group on its chosen value (or the first
 * one that can be chosen) and leaves it, the arrow keys move and select,
 * and a value that cannot be chosen is `disabled`, so the arrows skip it.
 * Every value stays shown; one that cannot be chosen says why in words
 * ("Sold out", "Not available in Black"), never by colour or strike-through
 * alone, its accessible name carries the reason ("XL, sold out"), and the
 * line under the group lists them, so a keyboard user learns of them too.
 * A colour value shows its swatch and its name. `autoComplete="off"` keeps a
 * browser from restoring a checked radio the page's state does not hold.
 * After a press of "Add to cart" before every axis is chosen, `prompt` puts
 * "Select a size" under the first axis without a value and joins it to the
 * group's description (08 §11.2; R1-S part 4c).
 *
 * Drawn for the storefront redesign (stage 1): the legend carries the chosen
 * value ("Size  M"), a value is a flat 44 px rectangle with the input colour
 * as its edge, the chosen one is filled in the foreground colour (17:1 with
 * its label), one that cannot be chosen has a dashed edge and its reason in
 * words (the label's colour at 80 %, so it reads on a filled chip too: the
 * chosen value can be one that has since sold out), and focus is an offset
 * outline.
 */
// "Not available in White" inside a name: only its first letter is lowered.
const lowerFirst = (text: string) => text.charAt(0).toLowerCase() + text.slice(1)

type PickerAxis = {
  code: string
  name: string
  values: { code: string; label: string; swatch_hex: string | null }[]
}

export function VariantPicker({
  axes,
  states,
  selection,
  primaryLabel,
  prompt = null,
  onChoose,
}: {
  axes: PickerAxis[]
  states: ValueState[][]
  selection: Record<string, string>
  // The chosen primary value's label, for the secondary axis's reasons.
  primaryLabel: string | null
  // "Select a size" under the axis `axis`, or null.
  prompt?: { axis: string; text: string } | null
  onChoose: (axis: string, value: string) => void
}) {
  return (
    <div className="flex flex-col gap-4">
      {axes.map((axis, index) => {
        const values = states[index]
        const reasonOf = (state: ValueState) =>
          state.reason === 'not_offered'
            ? t('storefront.product.value_not_available', { primary: primaryLabel ?? '' })
            : t('storefront.product.value_sold_out')
        const soldOut = values.filter((state) => state.reason === 'sold_out')
        const unavailable = values.filter((state) => state.reason === 'not_offered')
        const inPrimary = index > 0 && primaryLabel !== null
        const summaryId = `axis-${axis.code}-summary`
        const promptId = `axis-${axis.code}-prompt`
        const promptText = prompt?.axis === axis.code ? prompt.text : null
        const described = [
          soldOut.length + unavailable.length > 0 ? summaryId : null,
          promptText !== null ? promptId : null,
        ].filter((id) => id !== null)
        return (
          <fieldset
            key={axis.code}
            aria-describedby={described.length > 0 ? described.join(' ') : undefined}
          >
            <legend className="mb-2 flex gap-2 text-sm">
              <span className="font-medium">{axis.name}</span>{' '}
              {selection[axis.code] !== undefined ? (
                <span className="text-muted-foreground">
                  {values.find((state) => state.code === selection[axis.code])?.label}
                </span>
              ) : null}
            </legend>
            <div className="flex flex-wrap gap-2">
              {values.map((state) => {
                const swatch =
                  axis.values.find((value) => value.code === state.code)?.swatch_hex ?? null
                const id = `axis-${axis.code}-${state.code}`
                return (
                  <div key={state.code}>
                    <input
                      id={id}
                      type="radio"
                      name={`axis-${axis.code}`}
                      value={state.code}
                      checked={selection[axis.code] === state.code}
                      disabled={!state.selectable}
                      aria-label={
                        state.reason
                          ? t('storefront.product.value_with_reason', {
                              value: state.label,
                              reason: lowerFirst(reasonOf(state)),
                            })
                          : undefined
                      }
                      autoComplete="off"
                      className="peer sr-only"
                      onChange={() => onChoose(axis.code, state.code)}
                    />
                    <label
                      htmlFor={id}
                      className="border-input hover:border-foreground peer-checked:border-foreground peer-checked:bg-foreground peer-checked:text-background peer-focus-visible:outline-ring flex min-h-11 min-w-12 cursor-pointer flex-col items-center justify-center rounded-sm border px-3 py-1.5 text-sm peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-disabled:cursor-not-allowed peer-disabled:border-dashed peer-disabled:hover:border-input forced-colors:peer-checked:bg-[Highlight] forced-colors:peer-checked:text-[HighlightText] forced-colors:peer-checked:forced-color-adjust-none forced-colors:peer-checked:border-[HighlightText] forced-colors:peer-focus-visible:outline-[CanvasText]"
                    >
                      <span className="inline-flex items-center gap-1.5">
                        {swatch ? (
                          <span
                            aria-hidden="true"
                            className="border-border size-4 rounded-full border"
                            style={{ backgroundColor: swatch }}
                          />
                        ) : null}
                        {state.label}
                      </span>
                      {state.reason ? (
                        <span className="text-xs opacity-80">{reasonOf(state)}</span>
                      ) : null}
                    </label>
                  </div>
                )
              })}
            </div>
            {soldOut.length + unavailable.length > 0 ? (
              <p id={summaryId} className="text-muted-foreground mt-2 text-xs">
                {soldOut.length > 0
                  ? inPrimary
                    ? t('storefront.product.summary_sold_out_in', {
                        primary: primaryLabel,
                        values: soldOut.map((state) => state.label).join(', '),
                      })
                    : t('storefront.product.summary_sold_out', {
                        values: soldOut.map((state) => state.label).join(', '),
                      })
                  : null}
                {soldOut.length > 0 && unavailable.length > 0 ? ' ' : null}
                {unavailable.length > 0
                  ? t('storefront.product.summary_not_available', {
                      primary: primaryLabel ?? '',
                      values: unavailable.map((state) => state.label).join(', '),
                    })
                  : null}
              </p>
            ) : null}
            {promptText !== null ? (
              <p id={promptId} className="text-destructive mt-2 flex items-start gap-1.5 text-sm">
                <CircleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                <span>{promptText}</span>
              </p>
            ) : null}
          </fieldset>
        )
      })}
    </div>
  )
}
