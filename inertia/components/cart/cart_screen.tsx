import { useEffect, useRef, useState } from 'react'
import type { Data } from '@generated/data'
import { router, usePage } from '@inertiajs/react'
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
  priorityPhotoLine,
  flaggedLines,
  infoText,
  itemLabel,
  keepInfoNotices,
  lineAnchor,
  neighboursOf,
  noticeKey,
  removableLines,
  removedRowOf,
  withoutRow,
  type Cart,
  type CartLine,
  type CartNotice,
  type InfoNotice,
  type RemovedRow,
} from '@shared/ui/cart_notices'
import { cartFailure, writeGate, type FailedOutcome } from '@shared/ui/cart_writes'
import { chatEntryVisible } from '@shared/ui/chat_entry'
import { client } from '~/client'
import { useApiMutation } from '~/hooks/use_api_mutation'
import { announce } from '~/lib/announce'
import { t } from '~/lib/cart_text'
import { Button } from '~/components/ui/button'
import { TOUCH_BUTTON } from '~/lib/forms'
import { retryForGuest } from '~/lib/guest_session'
import { EmptyState } from '~/components/common/empty_state'
import { RateLimitNotice } from '~/components/forms/rate_limit_notice'
import { CartLineItem } from '~/components/cart/cart_line'
import { ChatLauncher } from '~/components/chat/chat_launcher'
import { CheckoutReviewDialog } from '~/components/cart/checkout_review_dialog'
import { ActionBar } from '~/components/common/action_bar'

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
 *   then announces the new subtotal politely (the write's answer, not a sum). A
 *   write holds the page from its start until that reload has finished
 *   (`writeGate`): the controls are `aria-disabled` and still focusable, and a
 *   press meanwhile is announced ("Updating your cart…"), never dropped
 *   without a word, so two writes never overlap and two reloads never finish
 *   out of order. A 404 on a line another tab removed reloads the cart and says
 *   "This item was already removed". A 429 shows the wait.
 * - Remove is tier 0 (08 §7.3): no confirmation. The line's place keeps an
 *   inline row "Removed {item}. Undo" until the customer leaves the page, with
 *   no timer (SC 2.2.1), anchored to its neighbours by id (`displayGroups`);
 *   Undo calls `addCartItem` with the old quantity, and its row goes when the
 *   reload that shows the line has finished. Focus moves to Undo when a line
 *   goes, and to the restored line after Undo, so a keyboard user never loses
 *   their place. When the browser shows this page from history, `cart` and
 *   `cart_count` are reloaded (`useRefreshCartOnHistory`).
 * - "Checkout" links to `/checkout`. While a line carries a blocking notice it
 *   opens `CheckoutReviewDialog` instead, with "Remove unavailable items" and
 *   "Review cart" (focus goes to the summary).
 * - Chat (chat part C2; 08 §11.3 "Chat link"): under "Checkout", one text link for
 *   each shop in the cart, opening the chat with `entry_point: cart`. A shop shows
 *   one only where `chatEntryVisible` allows it: chat on (`chatEnabled`, the shared
 *   prop) and the shop taking chats (`active`, the boolean each shop group carries). It is a link
 *   in the summary, never in the phone's bottom bar (`ActionBar`).
 */
type Answer = {
  item_count: number
  items_subtotal: { amount_minor: number }
  shops: { items: { id: string }[] }[]
  notices: CartNotice[]
}

// The first line of a failed write that the page can explain.
function failureText(outcome: FailedOutcome, context: 'line' | 'product') {
  switch (cartFailure(outcome)) {
    case 'gone':
      return context === 'line' ? t('cart.failure.gone') : t('cart.add.gone')
    case 'sold_out':
      return t('cart.failure.sold_out')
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

export function CartScreen({ cart, chatEnabled }: { cart: Cart; chatEnabled: boolean }) {
  // The page's content, whose primary button the phone's bottom bar stands in for.
  const scope = useRef<HTMLDivElement>(null)
  const mutation = useApiMutation()
  const [removed, setRemoved] = useState<RemovedRow[]>([])
  const [chosen, setChosen] = useState<Record<string, number>>({})
  const [problem, setProblem] = useState<string | null>(null)
  const guest = usePage<Data.SharedProps>().props.user === null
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
  // A write is under way, from its start until its reload has finished. The ref decides at once
  // (two presses in one tick), the state draws it.
  const [updating, setUpdating] = useState(false)
  const busy = useRef(false)

  const flagged = flaggedLines(cart)
  const lines = cartLines(cart)
  const groups = displayGroups(cart.shops, removed)
  const photoFirst = priorityPhotoLine(cart)
  const blocked = writeGate(updating, mutation.retryIn) !== 'open'
  // The shops whose chat link shows under "Checkout".
  const chatShops = cart.shops
    .filter((group) =>
      chatEntryVisible({
        enabled: chatEnabled,
        shopActive: group.shop.active ?? false,
        place: 'cart',
      })
    )
    .map((group) => group.shop)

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

  // A write starts, or is refused while another is under way (it ends with its reload).
  function begin() {
    if (busy.current) {
      announce(t('cart.updating'))
      return false
    }
    busy.current = true
    setUpdating(true)
    return true
  }

  function end() {
    busy.current = false
    setUpdating(false)
  }

  /*
   * Reloads only the cart's props, as docs/09 §13.3 rule 3 has it after a write,
   * and ends the write when the reload has finished: `then` runs first, with
   * whether the reload succeeded. A reload that failed says so; what the write
   * did is not undone, only not shown yet.
   */
  function refresh(then?: (reloaded: boolean) => void) {
    let reloaded = false
    router.reload({
      only: ['cart', 'cart_count'],
      onSuccess: () => {
        reloaded = true
      },
      // Another visit began meanwhile (a link was followed): nothing failed, and nothing is left to show.
      onCancel: () => {
        reloaded = true
      },
      onFinish: () => {
        then?.(reloaded)
        if (!reloaded) {
          const text = t('cart.failure.refresh')
          setProblem(text)
          announce(text)
        }
        end()
      },
    })
  }

  const totalOf = (answer: Answer) => formatNPR(answer.items_subtotal.amount_minor)

  /*
   * A write that failed: says why and ends the write. A line another tab
   * removed, and a removal that stopped part way (`reload`), also reload, so
   * what the customer sees is what the cart holds.
   */
  function failed(outcome: FailedOutcome, context: 'line' | 'product' = 'line', reload = false) {
    const text = failureText(outcome, context)
    if (text) {
      setProblem(text)
      announce(text)
    }
    if (reload || cartFailure(outcome) === 'gone') refresh()
    else end()
  }

  function settle(lineId: string) {
    setChosen((current) =>
      Object.fromEntries(Object.entries(current).filter(([id]) => id !== lineId))
    )
  }

  async function setQuantity(line: CartLine, quantity: number) {
    if (!begin()) return
    setProblem(null)
    setChosen((current) => ({ ...current, [line.id]: quantity }))
    // The same call accepts a new price: the unchanged quantity takes the variant's current price.
    const outcome = await mutation.run(
      retryForGuest(guest, () =>
        client.request('updateCartItem', {
          params: { cartItemId: line.id },
          body: { quantity },
          timeout: 30_000,
        })
      )
    )
    if (!outcome) {
      settle(line.id)
      return end()
    }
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

  // The row a line leaves, anchored to the entries around it as the page lists them now.
  function rowFor(line: CartLine, alsoRemoved: RemovedRow[] = []) {
    const placed = neighboursOf(displayGroups(cart.shops, [...removed, ...alsoRemoved]), line.id)
    const shop = placed?.shop ?? { slug: '', name: '' }
    return removedRowOf(line, shop, placed?.before ?? null, placed?.after ?? null)
  }

  async function remove(line: CartLine) {
    if (!begin()) return
    setProblem(null)
    const outcome = await mutation.run(
      retryForGuest(guest, () =>
        client.request('removeCartItem', { params: { cartItemId: line.id }, timeout: 30_000 })
      )
    )
    if (!outcome) return end()
    if (!outcome.ok) return failed(outcome)
    const row = rowFor(line)
    setRemoved((rows) => [...rows, row])
    focusNext.current = { undo: line.id }
    const said = t('cart.announce.removed', {
      item: itemLabel(line),
      count: outcome.data.data.item_count,
      total: totalOf(outcome.data.data),
    })
    refresh(() => announce(said))
  }

  async function undo(row: RemovedRow) {
    if (!begin()) return
    setProblem(null)
    const outcome = await mutation.run(
      retryForGuest(guest, () =>
        client.request('addCartItem', {
          body: { variant_id: row.variantId, quantity: row.quantity },
          timeout: 30_000,
        })
      )
    )
    if (!outcome) return end()
    const dropRow = () => setRemoved((rows) => withoutRow(rows, row.lineId))
    if (!outcome.ok) {
      // A product that is gone or sold out cannot come back: its row has nothing left to offer.
      const failure = cartFailure(outcome)
      if (failure === 'gone' || failure === 'sold_out') {
        dropRow()
        focusNext.current = null
        headingRef.current?.focus()
      }
      return failed(outcome, 'product')
    }
    const answer = outcome.data.data
    // A line another tab put back and this add took to 10 comes with its notice, kept like the others.
    const capped = answer.notices.filter((notice) => notice.kind === 'quantity_capped')
    if (capped.length > 0) setInfo((held) => keepInfoNotices(held, capped, answer))
    focusNext.current = { variant: row.variantId }
    const said = t('cart.announce.restored', { item: row.item, total: totalOf(answer) })
    // The row stays until the reload has shown the line, so the page is never empty in between.
    // It goes whatever the reload said: another Undo would add the line twice.
    refresh(() => {
      dropRow()
      announce(said)
    })
  }

  // "Remove unavailable items": every sold-out and unavailable line, one call each.
  async function removeUnavailable() {
    if (!begin()) return
    setProblem(null)
    const targets = removableLines(cart)
    const done: RemovedRow[] = []
    // One refresh for the whole press: the calls after it carry the new token.
    const removeAll = async () => {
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
    }
    const outcome = await mutation.run(retryForGuest(guest, removeAll))
    // What was removed stays undoable, whatever stopped the rest.
    if (done.length > 0) setRemoved((rows) => [...rows, ...done])
    if (!outcome) return end()
    // A removal that stopped part way reloads what was removed, then says what stopped it.
    if (!outcome.ok) return failed(outcome, 'line', done.length > 0)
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
    <>
      <div ref={scope} className="mx-auto max-w-7xl py-4">
        <h1
          ref={headingRef}
          tabIndex={-1}
          className="font-display mb-4 text-4xl leading-tight font-semibold break-words outline-none md:text-5xl"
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
          <EmptyState display heading={t('cart.empty_heading')} body={t('cart.empty_body')}>
            <Button asChild className={TOUCH_BUTTON}>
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
                    className="font-display border-b px-4 py-3 text-2xl font-semibold"
                  >
                    {t('cart.shop_heading', { shop: shop.name })}
                  </h2>
                  <ul className="divide-y px-4">
                    {entries.map((entry) =>
                      entry.type === 'line' ? (
                        <CartLineItem
                          key={entry.line.id}
                          line={entry.line}
                          priority={entry.line.id === photoFirst}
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
                className="h-fit rounded-lg border p-4 lg:sticky lg:top-[calc(var(--header-h)+1rem)]"
              >
                <h2 id="cart-summary-heading" className="font-display text-2xl font-semibold">
                  {t('cart.summary_heading')}
                </h2>
                <p className="mt-3 flex items-baseline justify-between gap-4 text-sm">
                  <span>{t('cart.summary_subtotal')}</span>
                  <span className="font-semibold tabular-nums">
                    {formatNPR(cart.items_subtotal.amount_minor)}
                  </span>
                </p>
                <p className="text-muted-foreground mt-2 text-sm">{t('cart.tax_included')}</p>
                <p className="text-muted-foreground mt-1 text-sm">{t('cart.delivery_note')}</p>
                {checkoutBlocked(cart) ? (
                  <Button
                    type="button"
                    size="lg"
                    className="mt-4 h-11 w-full text-base"
                    data-primary-action
                    onClick={() => {
                      // The dialog shows this message too, and an earlier one is not about it.
                      setProblem(null)
                      setDialogOpen(true)
                    }}
                  >
                    {t('cart.checkout')}
                  </Button>
                ) : (
                  <Button
                    asChild
                    size="lg"
                    className="mt-4 h-11 w-full text-base"
                    data-primary-action
                  >
                    <Link href="/checkout">{t('cart.checkout')}</Link>
                  </Button>
                )}
                {chatShops.length > 0 ? (
                  <ul className="mt-3 flex flex-col">
                    {chatShops.map((shop) => (
                      <li key={shop.slug}>
                        <ChatLauncher
                          entry={{ entryPoint: 'cart', shopSlug: shop.slug, shopName: shop.name }}
                          variant="text"
                        />
                      </li>
                    ))}
                  </ul>
                ) : null}
              </aside>
            ) : null}
          </div>
        ) : null}
        <CheckoutReviewDialog
          open={dialogOpen}
          onOpenChange={(next) => {
            if (!next && updating) return
            setDialogOpen(next)
          }}
          flagged={flagged}
          removable={removableLines(cart).length}
          pending={updating}
          retryIn={mutation.retryIn}
          problem={problem}
          onRemoveUnavailable={() => void removeUnavailable()}
          onReview={() => {
            afterDialog.current = 'summary'
            setDialogOpen(false)
          }}
          onCloseAutoFocus={onCloseAutoFocus}
        />
      </div>
      <ActionBar
        scope={scope}
        amountLabel={t('cart.summary_subtotal')}
        amount={formatNPR(cart.items_subtotal.amount_minor)}
      />
    </>
  )
}
