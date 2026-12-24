import { useEffect, useRef, useState } from 'react'
import { Link } from '@adonisjs/inertia/react'
import { toast } from 'sonner'
import type { Problem } from '@shared/api/problem'
import { productMoves, type ProductMove } from '@shared/ui/product_status'
import { catalogEditable } from '@shared/ui/shop_access'
import { asAnswered, type AnsweredMove } from '@shared/ui/shop_product_table'
import type { InertiaProps } from '~/types'
import { useApiMutation } from '~/hooks/use_api_mutation'
import { t } from '~/lib/i18n'
import { focusPageHeading } from '~/lib/page_heading'
import { can } from '~/lib/permissions'
import { Alert, AlertDescription, AlertTitle } from '~/components/ui/alert'
import { ProblemAlert } from '~/components/forms/problem_alert'
import { RateLimitNotice } from '~/components/forms/rate_limit_notice'
import {
  ArchiveDialog,
  MOVE_DONE,
  MoveMenu,
  moveProblemOf,
  sendMove,
} from '~/components/seller/product_moves'
import { ReadinessItems, type ReadinessItem } from '~/components/seller/product_readiness'
import type { ProductListItem } from '~/components/seller/products_table'

/*
 * The status moves of the products table's rows (docs/08 §2.5 `/products` row, §7.2, §7.3; R1-S
 * part 2f-iii): each row's "..." menu, what a refusal says above the table, and the archive
 * dialog. They are the page's, not the table's, because a move reads the list again and its row,
 * or the whole table, may then be gone.
 *
 * Each row offers the moves its product allows to a role with their permission while the shop may
 * change its catalogue (`productMoves`). Archiving asks first (tier 1). After a move a toast
 * confirms, the row shows the answered status at once (`asAnswered`) and the list is read again,
 * through the table's own reload, so it can't land on filters chosen meanwhile. Focus stays on the
 * row's menu button, which React keeps, and goes to the heading when the row left the list or
 * offers no move any more (08 §7.3 rule 1). A refused publish names the product, lists the gate's
 * items and links to its editor; any other failure shows above the table, and a move another tab
 * made first reads the list again. The moves share one request in flight and one `RATE_LIMITED`
 * wait.
 */
type Shop = NonNullable<InertiaProps['current_shop']>

const RATE_LIMIT_ID = 'products-move-rate-limit'

// The page's data is out of date: the product, the shop's status or the caller's role changed.
const STALE = new Set(['INVALID_STATE_TRANSITION', 'NOT_FOUND', 'SHOP_NOT_ACTIVE', 'FORBIDDEN'])

const focusRow = (productId: string) => {
  const button = document.querySelector<HTMLElement>(`[data-move-row="${productId}"]`)
  if (button) button.focus()
  else focusPageHeading()
}

export function useRowMoves({
  shop,
  reload,
}: {
  shop: Shop | null
  // The table's own (`useTableVisits`): `then` runs once the rows have been read again.
  reload: (then?: () => void) => void
}) {
  const mutation = useApiMutation()
  const [pending, setPending] = useState<{ id: string; move: ProductMove } | null>(null)
  const [answers, setAnswers] = useState<Record<string, AnsweredMove>>({})
  const [problem, setProblem] = useState<Problem | null>(null)
  const [offline, setOffline] = useState(false)
  const [refused, setRefused] = useState<{ item: ProductListItem; items: ReadinessItem[] } | null>(
    null
  )
  const refusedRef = useRef<HTMLDivElement>(null)
  // The product the archive dialog is about; it outlives the dialog's closing animation.
  const [archiving, setArchiving] = useState<ProductListItem | null>(null)
  const [archiveOpen, setArchiveOpen] = useState(false)
  // How many times the list was read again: an effect sees the rows that came.
  const [reads, setReads] = useState(0)

  useEffect(() => {
    if (reads > 0 && document.activeElement === document.body) focusPageHeading()
  }, [reads])

  useEffect(() => {
    if (refused) refusedRef.current?.focus()
  }, [refused])

  const readAgain = () => reload(() => setReads((before) => before + 1))

  function choose(item: ProductListItem, move: ProductMove) {
    setProblem(null)
    setOffline(false)
    setRefused(null)
    if (move === 'archive') {
      setArchiving(item)
      setArchiveOpen(true)
      return
    }
    void run(item, move)
  }

  async function run(item: ProductListItem, move: ProductMove) {
    if (!shop) return
    setPending({ id: item.id, move })
    const outcome = await mutation.run(sendMove(shop.slug, item.id, move))
    setPending(null)
    if (!outcome) return
    // useApiMutation shows the wait above the table, and in the archive dialog.
    if ('problem' in outcome && outcome.problem.code === 'RATE_LIMITED') return
    setArchiveOpen(false)
    if (outcome.ok) {
      const { status, version } = outcome.data.data
      setAnswers((before) => ({ ...before, [item.id]: { status, version } }))
      toast.success(t(MOVE_DONE[move], { title: item.title }))
      readAgain()
      return
    }
    if ('offline' in outcome) {
      setOffline(true)
      return
    }
    const found = outcome.problem
    if (found.code === 'VALIDATION_FAILED' && found.errors?.length) {
      setRefused({
        item,
        items: found.errors.map((entry) => ({
          field: entry.field ?? '',
          code: entry.code,
          message: entry.message,
        })),
      })
      return
    }
    setProblem(moveProblemOf(found))
    if (STALE.has(found.code)) readAgain()
  }

  // A role with neither move permission, or a shop that may not change its catalogue, has no moves.
  const mayMove =
    shop !== null &&
    catalogEditable(shop.status) &&
    (can(shop, 'shop.products.publish') || can(shop, 'shop.products.edit'))

  const menuOf = (item: ProductListItem) => {
    if (!shop) return null
    const moves = productMoves(item.status, shop.status, (permission) => can(shop, permission))
    if (moves.length === 0) return null
    return (
      <MoveMenu
        moves={moves}
        rowId={item.id}
        title={item.title}
        pending={pending?.id === item.id ? pending.move : null}
        blocked={mutation.pending || mutation.retryIn > 0}
        describedBy={mutation.retryIn > 0 ? RATE_LIMIT_ID : undefined}
        onMove={(move) => choose(item, move)}
      />
    )
  }

  return {
    mayMove,
    // The rows as the table draws them: with what a move answered, and each with its menu.
    rowsOf: (items: ProductListItem[]) =>
      items.map((listed) => {
        const product = asAnswered(listed, answers[listed.id])
        return { product, menu: menuOf(product) }
      }),
    notices: (
      <>
        <RateLimitNotice id={RATE_LIMIT_ID} seconds={mutation.retryIn} />
        <ProblemAlert problem={problem} offline={offline} entity="product" />
        {refused && shop && (
          <Alert role="alert" ref={refusedRef} tabIndex={-1} className="outline-none">
            <AlertTitle>
              {t('seller.products.refused_title', { title: refused.item.title })}
            </AlertTitle>
            <AlertDescription className="space-y-3">
              <ReadinessItems
                items={refused.items}
                editable={false}
                shopSlug={shop.slug}
                nameOf={() => undefined}
              />
              <Link
                route="seller.products.edit"
                routeParams={{ shopSlug: shop.slug, productId: refused.item.id }}
                className="text-link underline underline-offset-4"
              >
                {t('seller.products.refused_open', { title: refused.item.title })}
              </Link>
            </AlertDescription>
          </Alert>
        )}
      </>
    ),
    dialog: archiving && (
      <ArchiveDialog
        title={archiving.title}
        status={archiving.status}
        open={archiveOpen}
        onOpenChange={setArchiveOpen}
        pending={pending?.id === archiving.id && pending.move === 'archive'}
        retryIn={mutation.retryIn}
        onConfirm={() => void run(archiving, 'archive')}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          focusRow(archiving.id)
        }}
      />
    ),
  }
}
