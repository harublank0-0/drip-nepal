import type { Data } from '@generated/data'
import { useEffect, useId, useRef, useState, type RefObject } from 'react'
import { router, usePage } from '@inertiajs/react'
import { Link } from '@adonisjs/inertia/react'
import { CheckIcon, CircleAlertIcon } from 'lucide-react'
import { CART_LIMITS } from '@shared/constants/limits'
import {
  addResult,
  addToCartState,
  axisNameInSentence,
  heldQuantity,
  soldOutAxisName,
  staleProduct,
  type AddAxis,
  type AddResult,
  type AddVariant,
} from '@shared/ui/add_to_cart'
import type { Selection } from '@shared/ui/variant_selection'
import { client } from '~/client'
import { useApiMutation } from '~/hooks/use_api_mutation'
import { announce } from '~/lib/announce'
import { t } from '~/lib/cart_text'
import { cn } from '~/lib/utils'
import { Button } from '~/components/ui/button'
import { RateLimitNotice } from '~/components/forms/rate_limit_notice'
import { LOOK_DISABLED } from '~/lib/forms'
import { retryForGuest } from '~/lib/guest_session'

/*
 * The product page's quantity and "Add to cart" (docs/08 §11.2; 01
 * AC-FR-SRCH-004-3; 02 AC-J02-04, AC-J02-05; R1-S part 4c). The rules are
 * `shared/ui/add_to_cart.ts`.
 *
 * - The quantity is a native `<select>` of 1 to min(10, what the chosen
 *   variant has), so it works and is announced by every assistive technology;
 *   before a full choice it is disabled and offers 1.
 * - Before every axis is chosen the button is `aria-disabled="true"`, not
 *   `disabled`: it stays in the tab order, and a press moves focus to the first
 *   axis without a value and shows "Select a size" under it (`onIncomplete`),
 *   with no API call. A product without axes is complete at once.
 * - When every variant is sold out the button is replaced by the text "Sold
 *   out".
 * - With a full choice a press sends `addCartItem` with the variant and the
 *   quantity only; the server prices the line. On 200 the header's count takes
 *   the answer's `item_count` without a round trip (a client-side visit that
 *   replaces the `cart_count` prop, as `?variant=` replaces `selection`), "Added
 *   to cart. 3 items in your cart." is announced politely, "View cart" links to
 *   the cart, and a `quantity_capped` notice adds "Limited to 10 per order". 409
 *   `OUT_OF_STOCK` and 404 say so next to the button, announce it politely and reload the
 *   product's props, so the picker shows what is left, with the customer's
 *   choices kept. A 422 `too_many` says "Your cart is full: it holds 50
 *   different items at most. Remove one first." A 429 shows the wait (`RateLimitNotice`) and keeps the button
 *   `aria-disabled` until it ends. The messages are shown for the choice they
 *   were made for.
 */
export function selectPrompt(axis: AddAxis) {
  return t('cart.add.select_axis', { axis: axisNameInSentence(axis) })
}

function resultText(result: AddResult, axes: AddAxis[]) {
  switch (result.kind) {
    case 'added':
      return t('cart.add.added')
    case 'sold_out': {
      const axis = soldOutAxisName(axes)
      return axis ? t('cart.add.sold_out_axis', { axis }) : t('cart.add.sold_out_item')
    }
    case 'gone':
      return t('cart.add.gone')
    case 'full':
      return t('cart.failure.full', { lines: CART_LIMITS.maxLines })
    case 'offline':
      return t('common.form.offline')
    case 'failed':
      return t('common.form.failed')
    default:
      return null
  }
}

/*
 * The state of the page's add control, in a hook so that the control under
 * the options and the phone's sticky bar (`StickyBuyBar`) share one quantity,
 * one request in flight and one result: a press on either is the same press.
 * `buttonRef` is the page's own button and `soldOutRef` the "Sold out" line
 * that stands in its place, which the bar watches; they are returned beside
 * the control, not in it, so reading the control never touches a ref during
 * render.
 */
export function useAddToCart({
  axes,
  variants,
  selection,
  onIncomplete,
}: {
  axes: AddAxis[]
  variants: AddVariant[]
  selection: Selection
  // A press before every axis has a value: the page shows the prompt and moves focus.
  onIncomplete: (axis: AddAxis) => void
}) {
  const quantityId = useId()
  const buttonRef = useRef<HTMLButtonElement>(null)
  // The "Sold out" line that stands where the button was, which the bar watches when it keeps an answer.
  const soldOutRef = useRef<HTMLDivElement>(null)
  const [wanted, setWanted] = useState(1)
  const [shown, setShown] = useState<{ result: AddResult; signature: string } | null>(null)
  const mutation = useApiMutation()
  const guest = usePage<Data.SharedProps>().props.user === null
  const state = addToCartState(axes, variants, selection)
  const signature = JSON.stringify(selection)
  const result = shown && shown.signature === signature ? shown.result : null
  // What went wrong, for the choice it was made for; "Added to cart" has its own block.
  const failure = result && result.kind !== 'added' ? resultText(result, axes) : null

  async function press() {
    if (state.kind === 'incomplete') {
      announce(selectPrompt(state.missing))
      onIncomplete(state.missing)
      return
    }
    if (state.kind !== 'ready') return
    const quantity = heldQuantity(wanted, state.quantities)
    setShown(null)
    const outcome = await mutation.run(
      retryForGuest(guest, () =>
        client.request('addCartItem', {
          body: { variant_id: state.variant.id, quantity },
          timeout: 30_000,
        })
      )
    )
    if (!outcome) return
    const answer = addResult(outcome)
    setShown({ result: answer, signature })
    const said = resultText(answer, axes)
    if (answer.kind === 'added') {
      router.replaceProp('cart_count', answer.count)
      // "Added to cart. 3 items in your cart.", and the cap when the add hit it.
      const added = t('cart.add.announce', { count: answer.count })
      const capped = t('cart.add.capped', { max: CART_LIMITS.quantity.max })
      announce(answer.capped ? `${added} ${capped}.` : added)
    } else if (said) {
      announce(said)
    }
    if (staleProduct(answer)) {
      // The product's variants only, so the customer's choices (page state) stay.
      router.reload({ only: ['product'] })
    }
  }

  const buy = {
    state,
    quantityId,
    wanted,
    setWanted,
    quantities: state.kind === 'ready' ? state.quantities : [1],
    pending: mutation.pending,
    retryIn: mutation.retryIn,
    // Pressing still works while incomplete (it leads to the axis); it does nothing while a request runs.
    blocked: state.kind === 'incomplete' || mutation.pending || mutation.retryIn > 0,
    result,
    failure,
    press,
  }
  return { buy, buttonRef, soldOutRef }
}

export type AddToCartControl = ReturnType<typeof useAddToCart>['buy']

export function AddToCart({
  buy,
  buttonRef,
  soldOutRef,
}: {
  buy: AddToCartControl
  buttonRef: RefObject<HTMLButtonElement | null>
  soldOutRef: RefObject<HTMLDivElement | null>
}) {
  const { state, quantityId, quantities, failure, result } = buy
  // This button's own press found the item sold out, so the line below takes its place and focus
  // fell to the page: focus follows the answer (the phone's bar does the same for its button).
  const pressed = useRef(false)
  const refused = state.kind === 'sold_out' && failure !== null
  useEffect(() => {
    const active = document.activeElement
    if (refused && pressed.current && (!active || active === document.body)) {
      soldOutRef.current?.focus()
    }
  }, [refused, soldOutRef])
  if (state.kind === 'sold_out') {
    return (
      <div ref={soldOutRef} tabIndex={-1} className="flex flex-col gap-2 outline-none">
        <p className="text-sm font-medium">{t('storefront.product.sold_out')}</p>
        {failure ? <Failure text={failure} /> : null}
      </div>
    )
  }

  const rateLimitId = `${quantityId}-rate-limit`
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <label htmlFor={quantityId} className="text-sm font-medium">
          {t('cart.add.quantity')}
        </label>
        <select
          id={quantityId}
          value={state.kind === 'ready' ? heldQuantity(buy.wanted, quantities) : 1}
          disabled={state.kind !== 'ready'}
          onChange={(event) => buy.setWanted(Number(event.target.value))}
          className="border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 h-11 rounded-md border px-2 text-sm outline-none focus-visible:ring-3 disabled:opacity-50 dark:bg-input/30"
        >
          {quantities.map((quantity) => (
            <option key={quantity} value={quantity}>
              {quantity}
            </option>
          ))}
        </select>
      </div>
      <Button
        ref={buttonRef}
        type="button"
        size="lg"
        aria-disabled={buy.blocked || undefined}
        aria-describedby={buy.retryIn > 0 ? rateLimitId : undefined}
        className={cn(LOOK_DISABLED, 'h-12 w-full text-base')}
        onClick={() => {
          pressed.current = true
          void buy.press()
        }}
      >
        {buy.pending ? t('cart.add.adding') : t('cart.add.button')}
      </Button>
      <RateLimitNotice id={rateLimitId} seconds={buy.retryIn} />
      {result?.kind === 'added' ? (
        <AddedLine capped={result.capped} />
      ) : failure ? (
        <Failure text={failure} />
      ) : null}
    </div>
  )
}

// "Added to cart" with a way to the cart, and the cap when the add hit it.
export function AddedLine({ capped }: { capped: boolean }) {
  return (
    <div className="flex flex-col gap-1 text-sm">
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="inline-flex items-center gap-1.5 font-medium">
          <CheckIcon aria-hidden="true" className="size-4" />
          {t('cart.add.added')}
        </span>
        <Link href="/cart" className="text-link rounded-sm underline underline-offset-4">
          {t('cart.add.view_cart')}
        </Link>
      </p>
      {capped ? (
        <p className="text-muted-foreground">
          {t('cart.add.capped', { max: CART_LIMITS.quantity.max })}
        </p>
      ) : null}
    </div>
  )
}

// A refusal or failure next to the button: an icon and text, never colour alone (SC 1.4.1).
export function Failure({ text }: { text: string }) {
  return (
    <p className="text-destructive flex items-start gap-1.5 text-sm">
      <CircleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <span>{text}</span>
    </p>
  )
}
