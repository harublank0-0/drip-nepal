import { useEffect, useRef, useState } from 'react'
import { router } from '@inertiajs/react'
import { Link } from '@adonisjs/inertia/react'
import { TuyauHTTPError } from '@tuyau/core/client'
import { CircleAlertIcon, InfoIcon, TriangleAlertIcon } from 'lucide-react'
import { formatNPR } from '@shared/format/money'
import { CART_LIMITS } from '@shared/constants/limits'
import {
  blockingNotices,
  cartLines,
  checkoutBlocked,
  displayGroups,
  flaggedLines,
  infoText,
  itemLabel,
  keepInfoNotices,
  lineAnchor,
  noticeKey,
  removableLines,
  removedRowOf,
  type Cart,
  type CartLine,
  type InfoNotice,
  type RemovedRow,
} from '@shared/ui/cart_notices'
import { cartFailure, type FailedOutcome } from '@shared/ui/cart_writes'
import { client } from '~/client'
import { useApiMutation } from '~/hooks/use_api_mutation'
import { announce } from '~/lib/announce'
import { t } from '~/lib/cart_text'
import { Button } from '~/components/ui/button'
import { EmptyState } from '~/components/common/empty_state'
import { RateLimitNotice } from '~/components/forms/rate_limit_notice'
import { CartLineItem } from '~/components/cart/cart_line'
import { CheckoutReviewDialog } from '~/components/cart/checkout_review_dialog'

/*
 * The cart page's content (docs/08 §2.2, §3.1, §11.3; 02 J-03, AC-J03-01 to
 * AC-J03-06; 01 FR-CART-001 to FR-CART-003 without the shipping estimate, 01
 * §5.5; R1-S part 4c). The cart is the `cart` prop, `getCart`'s answer for a
 * guest or a signed-in customer: lines grouped by shop with each group's
 * subtotal, the cart's subtotal, and a line saying the delivery fee is worked
 * out at checkout (R1-S has no shipping estimate). No notice, total or limit is
 * worked out here (08 §11.3 "Source of truth"); the page lays out what the
 * server sent and sends writes through the cart's JSON operations (ADR-0004).
 *
 * - Notices. A summary at the top ("2 items in your cart changed. Review them
 *   before checkout.") links to each flagged line and is announced politely
 *   once on load, without moving focus. Each line shows its own notice
 *   (`CartLineItem`). `merge_capped` and `quantity_capped` are shown at the top
 *   with "Dismiss"; the server shows a merge notice once, so the page keeps what
 *   it has been given until it is dismissed (`keepInfoNotices`).
 * - Writes. After each one the page reloads only `cart` and `cart_count`, and
 *   then announces the new subtotal politely (the write's answer, not a sum). A 404 on a
 *   line another tab removed reloads the cart and says "This item was already
 *   removed". A 429 shows the wait and keeps the actions `aria-disabled`.
 * - Remove is tier 0 (08 §7.3): no confirmation. The line's place keeps an
 *   inline row "Removed {item}. Undo" until the customer leaves the page, with
 *   no timer (SC 2.2.1); Undo calls `addCartItem` with the old quantity. Focus
 *   moves to Undo when a line goes, and to the restored line after Undo, so a
 *   keyboard user never loses their place.
 * - "Checkout" links to `/checkout`. While a line carries a blocking notice it
 *   opens `CheckoutReviewDialog` instead, with "Remove unavailable items" and
 *   "Review cart" (focus goes to the summary).
 */
type Answer = { item_count: number; items_subtotal: { amount_minor: number } }

// The first line of a failed write that the page can explain.
function failureText(outcome: FailedOutcome, context: 'line' | 'product') {
  switch (cartFailure(outcome)) {
    case 'gone':
      return context === 'line' ? t('cart.failure.gone') : t('cart.add.gone')
    case 'sold_out':
      return t('cart.failure.sold_out')
    case 'offline':
      return t('common.form.offline')
    case 'failed':
      return t('common.form.failed')
    default:
      return null
  }
}

export function CartScreen({ cart }: { cart: Cart }) {
  const mutation = useApiMutation()
  const [removed, setRemoved] = useState<RemovedRow[]>([])
  const [chosen, setChosen] = useState<Record<string, number>>({})
  const [problem, setProblem] = useState<string | null>(null)
  const [dialogOpen, setDialogOpen] = useState(false)
  // The notices held until dismissed; kept in step with the props when they change.
  const [info, setInfo] = useState<InfoNotice[]>(() => keepInfoNotices([], cart.notices, cart))
  const [seen, setSeen] = useState(cart)
  if (seen !== cart) {
    setSeen(cart)
    setInfo((held) => keepInfoNotices(held, cart.notices, cart))
  }
  const headingRef = useRef<HTMLHeadingElement>(null)
  const summaryRef = useRef<HTMLDivElement>(null)
  // Where focus goes once the element exists: Undo of a removed line, or a restored line.
  const focusNext = useRef<{ undo: string } | { variant: string } | null>(null)
  // Where focus goes when the checkout dialog has closed, instead of back to "Checkout".
  const afterDialog = useRef<'summary' | { undo: string } | null>(null)

  const flagged = flaggedLines(cart)
  const lines = cartLines(cart)
  const groups = displayGroups(cart.shops, removed)
  const blocked = mutation.retryIn > 0

  // The summary is announced once, when the page loads (08 §11.3 "Placement").
  const flaggedOnLoad = useRef(flagged.length)
  useEffect(() => {
    if (flaggedOnLoad.current > 0) {
      announce(t('cart.changed.summary', { count: flaggedOnLoad.current }))
    }
  }, [])

  useEffect(() => {
    const target = focusNext.current
    if (!target) return
    const element =
      'undo' in target
        ? document.getElementById(`undo-${target.undo}`)
        : document.querySelector<HTMLElement>(`li[data-variant-id="${target.variant}"]`)
    if (!element) return
    focusNext.current = null
    element.focus()
  }, [cart, removed])

  // Reloads only the cart's props, as docs/09 §13.3 rule 3 has it after a write.
  function refresh(onFinish?: () => void) {
    router.reload({
      only: ['cart', 'cart_count'],
      onFinish: () => onFinish?.(),
    })
  }

  const totalOf = (answer: Answer) => formatNPR(answer.items_subtotal.amount_minor)

  function failed(outcome: FailedOutcome, context: 'line' | 'product' = 'line') {
    const text = failureText(outcome, context)
    if (text) {
      setProblem(text)
      announce(text)
    }
    // A line another tab removed: what the customer sees is out of date.
    if (cartFailure(outcome) === 'gone') refresh()
  }

  function settle(lineId: string) {
    setChosen((current) =>
      Object.fromEntries(Object.entries(current).filter(([id]) => id !== lineId))
    )
  }

  async function setQuantity(line: CartLine, quantity: number) {
    setProblem(null)
    setChosen((current) => ({ ...current, [line.id]: quantity }))
    // The same call accepts a new price: the unchanged quantity takes the variant's current price.
    const outcome = await mutation.run(() =>
      client.request('updateCartItem', {
        params: { cartItemId: line.id },
        body: { quantity },
        timeout: 30_000,
      })
    )
    if (!outcome) return settle(line.id)
    if (!outcome.ok) {
      settle(line.id)
      return failed(outcome)
    }
    const said = t('cart.announce.updated', { total: totalOf(outcome.data.data) })
    refresh(() => {
      settle(line.id)
      announce(said)
    })
  }

  // The row a line leaves: its place among its shop's lines that are still shown.
  function rowFor(line: CartLine, alsoRemoved: RemovedRow[] = []) {
    const group = cart.shops.find((candidate) =>
      candidate.items.some((item) => item.id === line.id)
    )
    const gone = new Set([...removed, ...alsoRemoved].map((row) => row.lineId))
    const shown = group ? group.items.filter((item) => !gone.has(item.id)) : []
    return removedRowOf(
      line,
      group?.shop ?? { slug: '', name: '' },
      Math.max(0, shown.indexOf(line))
    )
  }

  async function remove(line: CartLine) {
    setProblem(null)
    const outcome = await mutation.run(() =>
      client.request('removeCartItem', { params: { cartItemId: line.id }, timeout: 30_000 })
    )
    if (!outcome) return
    if (!outcome.ok) return failed(outcome)
    setRemoved((rows) => [...rows, rowFor(line)])
    focusNext.current = { undo: line.id }
    const said = t('cart.announce.removed', {
      item: itemLabel(line),
      count: outcome.data.data.item_count,
      total: totalOf(outcome.data.data),
    })
    refresh(() => announce(said))
  }

  async function undo(row: RemovedRow) {
    setProblem(null)
    const outcome = await mutation.run(() =>
      client.request('addCartItem', {
        body: { variant_id: row.variantId, quantity: row.quantity },
        timeout: 30_000,
      })
    )
    if (!outcome) return
    if (!outcome.ok) {
      // A product that is gone or sold out cannot come back: its row has nothing left to offer.
      const failure = cartFailure(outcome)
      if (failure === 'gone' || failure === 'sold_out') {
        setRemoved((rows) => rows.filter((candidate) => candidate.lineId !== row.lineId))
        focusNext.current = null
        headingRef.current?.focus()
      }
      return failed(outcome, 'product')
    }
    setRemoved((rows) => rows.filter((candidate) => candidate.lineId !== row.lineId))
    focusNext.current = { variant: row.variantId }
    const said = t('cart.announce.restored', { item: row.item, total: totalOf(outcome.data.data) })
    refresh(() => announce(said))
  }

  // "Remove unavailable items": every sold-out and unavailable line, one call each.
  async function removeUnavailable() {
    setProblem(null)
    const targets = removableLines(cart)
    const done: RemovedRow[] = []
    const outcome = await mutation.run(async () => {
      let last: { data: Answer } | null = null
      for (const line of targets) {
        try {
          last = await client.request('removeCartItem', {
            params: { cartItemId: line.id },
            timeout: 30_000,
          })
          done.push(rowFor(line, done))
        } catch (error) {
          // Removed from another tab meanwhile: nothing left to do for this one.
          if (error instanceof TuyauHTTPError && error.status === 404) continue
          throw error
        }
      }
      return last
    })
    // What was removed stays undoable, whatever stopped the rest.
    if (done.length > 0) setRemoved((rows) => [...rows, ...done])
    if (!outcome) return
    if (!outcome.ok) return failed(outcome)
    // "Checkout" may be gone with the last line, so focus goes to the first Undo.
    afterDialog.current = done.length > 0 ? { undo: done[0].lineId } : null
    setDialogOpen(false)
    const answer = outcome.data?.data
    const said = answer
      ? t('cart.announce.removed_many', {
          removed: done.length,
          count: answer.item_count,
          total: totalOf(answer),
        })
      : t('cart.failure.gone')
    refresh(() => announce(said))
  }

  function dismiss(notice: InfoNotice) {
    setInfo((held) => held.filter((candidate) => noticeKey(candidate) !== noticeKey(notice)))
    // The button is gone: focus goes to the page's heading, not the top of the document.
    headingRef.current?.focus()
  }

  function onCloseAutoFocus(event: Event) {
    const target = afterDialog.current
    afterDialog.current = null
    if (!target) return
    event.preventDefault()
    if (target === 'summary') summaryRef.current?.focus()
    else document.getElementById(`undo-${target.undo}`)?.focus()
  }

  return (
    <div className="mx-auto max-w-7xl py-4">
      <h1
        ref={headingRef}
        tabIndex={-1}
        className="font-heading mb-4 text-2xl font-semibold tracking-tight outline-none md:text-3xl"
      >
        {t('cart.heading')}
      </h1>
      <div className="mb-4 flex flex-col gap-3 empty:hidden">
        <RateLimitNotice seconds={mutation.retryIn} />
        {problem ? (
          <p className="text-destructive flex items-start gap-2 text-sm">
            <CircleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            <span>{problem}</span>
          </p>
        ) : null}
        {flagged.length > 0 ? (
          <div
            ref={summaryRef}
            tabIndex={-1}
            className="focus-visible:ring-ring/50 rounded-lg border p-3 outline-none focus-visible:ring-3"
          >
            <p className="flex items-start gap-2 text-sm font-medium">
              <TriangleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
              <span>{t('cart.changed.summary', { count: flagged.length })}</span>
            </p>
            <ul className="mt-2 flex flex-col gap-1 ps-6 text-sm">
              {flagged.map(({ line }) => (
                <li key={line.id}>
                  <a
                    href={`#${lineAnchor(line.id)}`}
                    className="text-link rounded-sm underline underline-offset-4"
                  >
                    {itemLabel(line)}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {info.map((notice) => {
          const text = infoText(notice, cart)
          if (!text) return null
          const max = CART_LIMITS.quantity.max
          const sentence =
            text.id === 'merge_dropped'
              ? t('cart.info.merge_dropped', { lines: CART_LIMITS.maxLines })
              : text.id === 'merge_capped'
                ? t('cart.info.merge_capped', { item: text.item, max })
                : t('cart.info.quantity_capped', { item: text.item, max })
          return (
            <div
              key={noticeKey(notice)}
              className="flex items-start justify-between gap-3 rounded-lg border px-3 py-2 text-sm"
            >
              <p className="flex items-start gap-2">
                <InfoIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
                <span>{sentence}</span>
              </p>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={
                  text.id === 'merge_dropped'
                    ? undefined
                    : t('cart.info.dismiss_label', { item: text.item })
                }
                onClick={() => dismiss(notice)}
              >
                {t('cart.info.dismiss')}
              </Button>
            </div>
          )
        })}
      </div>
      {lines.length === 0 ? (
        <EmptyState heading={t('cart.empty_heading')} body={t('cart.empty_body')}>
          <Button asChild>
            <Link href="/">{t('cart.keep_shopping')}</Link>
          </Button>
        </EmptyState>
      ) : null}
      {groups.length > 0 ? (
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1fr)_20rem]">
          <div className="flex flex-col gap-6">
            {groups.map(({ shop, entries, subtotal }) => (
              <section
                key={shop.slug}
                aria-labelledby={`cart-shop-${shop.slug}`}
                className="rounded-lg border"
              >
                <h2
                  id={`cart-shop-${shop.slug}`}
                  className="border-b px-4 py-3 text-base font-semibold"
                >
                  {t('cart.shop_heading', { shop: shop.name })}
                </h2>
                <ul className="divide-y px-4">
                  {entries.map((entry) =>
                    entry.type === 'line' ? (
                      <CartLineItem
                        key={entry.line.id}
                        line={entry.line}
                        notices={blockingNotices(cart, entry.line.id)}
                        quantity={chosen[entry.line.id] ?? entry.line.quantity}
                        blocked={blocked}
                        onQuantity={(line, quantity) => void setQuantity(line, quantity)}
                        onAccept={(line) => void setQuantity(line, line.quantity)}
                        onRemove={(line) => void remove(line)}
                      />
                    ) : (
                      <li
                        key={entry.row.lineId}
                        className="flex flex-wrap items-center gap-x-3 gap-y-2 py-4 text-sm"
                      >
                        <span>{t('cart.removed.row', { item: entry.row.item })}</span>
                        <Button
                          id={`undo-${entry.row.lineId}`}
                          type="button"
                          variant="outline"
                          size="sm"
                          aria-disabled={blocked || undefined}
                          aria-label={t('cart.removed.undo_label', { item: entry.row.item })}
                          className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
                          onClick={() => void undo(entry.row)}
                        >
                          {t('cart.removed.undo')}
                        </Button>
                      </li>
                    )
                  )}
                </ul>
                {subtotal ? (
                  <p className="flex items-baseline justify-between gap-4 border-t px-4 py-3 text-sm">
                    <span>{t('cart.shop_subtotal', { shop: shop.name })}</span>
                    <span className="font-semibold tabular-nums">
                      {formatNPR(subtotal.amount_minor)}
                    </span>
                  </p>
                ) : null}
              </section>
            ))}
          </div>
          {lines.length > 0 ? (
            <aside
              aria-labelledby="cart-summary-heading"
              className="h-fit rounded-lg border p-4 lg:sticky lg:top-4"
            >
              <h2 id="cart-summary-heading" className="text-base font-semibold">
                {t('cart.summary_heading')}
              </h2>
              <p className="mt-3 flex items-baseline justify-between gap-4 text-sm">
                <span>{t('cart.summary_subtotal')}</span>
                <span className="font-semibold tabular-nums">
                  {formatNPR(cart.items_subtotal.amount_minor)}
                </span>
              </p>
              <p className="text-muted-foreground mt-2 text-sm">{t('cart.delivery_note')}</p>
              {checkoutBlocked(cart) ? (
                <Button
                  type="button"
                  size="lg"
                  className="mt-4 min-h-11 w-full md:min-h-9"
                  onClick={() => setDialogOpen(true)}
                >
                  {t('cart.checkout')}
                </Button>
              ) : (
                <Button asChild size="lg" className="mt-4 min-h-11 w-full md:min-h-9">
                  <Link href="/checkout">{t('cart.checkout')}</Link>
                </Button>
              )}
            </aside>
          ) : null}
        </div>
      ) : null}
      <CheckoutReviewDialog
        open={dialogOpen}
        onOpenChange={(next) => {
          if (!next && mutation.pending) return
          setDialogOpen(next)
        }}
        flagged={flagged}
        removable={removableLines(cart).length}
        pending={mutation.pending}
        retryIn={mutation.retryIn}
        onRemoveUnavailable={() => void removeUnavailable()}
        onReview={() => {
          afterDialog.current = 'summary'
          setDialogOpen(false)
        }}
        onCloseAutoFocus={onCloseAutoFocus}
      />
    </div>
  )
}
