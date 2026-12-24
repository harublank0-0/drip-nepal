import { useState } from 'react'
import { toast } from 'sonner'
import { stockChangesOffered } from '@shared/ui/stock'
import type { InertiaProps } from '~/types'
import { useHeldAdjustment } from '~/hooks/use_held_adjustment'
import { useRowFocus } from '~/hooks/use_row_focus'
import { t } from '~/lib/i18n'
import { can } from '~/lib/permissions'
import { RowMenu } from '~/components/seller/data_table/row_menu'
import type { InventoryProduct, InventoryVariant } from '~/components/seller/inventory_table'
import {
  AdjustStockDialog,
  CountStockDialog,
  type StockVariant,
} from '~/components/seller/stock_dialogs'

/*
 * The stock changes of the stock table's rows (docs/08 §2.5 `/inventory` row, §7.2, §7.3; 02
 * J-11): each variant's "..." menu with "Adjust stock" and "Count stock", for a role with
 * `shop.inventory.adjust` while the shop may change its stock (`stockChangesOffered`: the writes'
 * `products_edit` gate), and the form dialog a choice opens (stock_dialogs.tsx), which shows the
 * variant's numbers as last read. They are the page's, not the table's, because a change reads the
 * list again and its row may then be gone.
 *
 * A closed dialog hands focus to the variant's button. After a save a toast gives the new on-hand
 * number and the list is read again, through the table's own reload, so it can't land on filters
 * chosen meanwhile; when the variant left the list, as a restocked one leaves "Out of stock", focus
 * goes to the heading (`useRowFocus`, 08 §7.3 rule 1). A refusal or a timeout reads the list again
 * too, under the open dialog.
 */
type Shop = NonNullable<InertiaProps['current_shop']>
type StockAction = 'adjust' | 'count'

export function useStockActions({
  shop,
  products,
  reload,
}: {
  shop: Shop | null
  products: InventoryProduct[]
  // The table's own (`useTableVisits`).
  reload: (then?: () => void) => void
}) {
  // The dialog's variant outlives its closing animation; `open` says whether it shows. Each
  // opening is a new `turn`, which mounts a fresh dialog, so it starts empty for its variant.
  const [dialog, setDialog] = useState<{
    action: StockAction
    variant: StockVariant
    turn: number
  } | null>(null)
  const [open, setOpen] = useState(false)
  const { focusRow, readAgain } = useRowFocus(reload)
  const listed = (variantId: string) =>
    products
      .flatMap((product) => product.variants)
      .find((variant) => variant.variant_id === variantId)
  // The key of an adjustment whose answer was lost, for the next dialog.
  const adjustingRef = useHeldAdjustment(open, (variantId) => listed(variantId)?.on_hand)

  const mayChange =
    shop !== null && stockChangesOffered(shop.status, (permission) => can(shop, permission))

  function openDialog(action: StockAction, variant: StockVariant) {
    setDialog((previous) => ({ action, variant, turn: (previous?.turn ?? 0) + 1 }))
    setOpen(true)
  }

  function onSaved(variant: StockVariant, onHand: number) {
    // A count, too, ends an adjustment that may have been saved before it.
    adjustingRef.current = null
    toast.success(t('seller.stock.saved', { sku: variant.sku, on_hand: onHand }))
    readAgain(variant.variant_id)
  }

  const dialogFor = (current: Shop, { action, variant, turn }: NonNullable<typeof dialog>) => {
    const props = {
      shopSlug: current.slug,
      // As the list last read it, so a reopened or refused dialog shows the current numbers.
      variant: listed(variant.variant_id) ?? variant,
      open,
      onOpenChange: setOpen,
      onSaved,
      onStale: () => reload(),
      onCloseAutoFocus: (event: Event) => {
        event.preventDefault()
        focusRow(variant.variant_id)
      },
    }
    return action === 'adjust' ? (
      <AdjustStockDialog key={turn} intent={adjustingRef} {...props} />
    ) : (
      <CountStockDialog key={turn} {...props} />
    )
  }

  return {
    mayChange,
    menuOf: (variant: InventoryVariant) =>
      mayChange ? (
        <RowMenu<StockAction>
          rowId={variant.variant_id}
          label={t('seller.stock.actions_for', { sku: variant.sku })}
          choices={[
            { id: 'adjust', label: t('seller.stock.adjust') },
            { id: 'count', label: t('seller.stock.count') },
          ]}
          onChoose={(action) => openDialog(action, variant)}
        />
      ) : null,
    dialog: shop && dialog && dialogFor(shop, dialog),
  }
}
