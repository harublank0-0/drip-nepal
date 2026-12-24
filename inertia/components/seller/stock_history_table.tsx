import { formatDateTime } from '@shared/format/date'
import { t } from '~/lib/i18n'
import { dataTableColumns, type DataTableColumns } from '~/components/seller/data_table/columns'
import { DayAndClock } from '~/components/seller/data_table/day_and_clock'
import { movementWhat } from '~/components/seller/inventory_table'

/*
 * The columns of a variant's stock history, `/seller/{shopSlug}/inventory/{variantId}` (docs/08
 * §2.5, §6.3, §7.2; 02 J-11 step 4), for the shared data table: what changed (the kind, or an
 * adjustment's reason, the row's header), when, the change to on hand and to reserved, who (a
 * role, never a name), and the note with the request ID support can trace. The history has one
 * order, newest first, so no column sorts. A phone shows the change with its two numbers, and the
 * rest under it.
 */
export type StockMovement = {
  id: string
  kind: string
  reason_code: string
  on_hand_delta: number
  reserved_delta: number
  note: string | null
  actor: string
  request_id: string | null
  created_at: string
}

const ACTOR_LABEL: Record<string, Parameters<typeof t>[0]> = {
  you: 'seller.stock.actor.you',
  owner: 'seller.role.owner',
  manager: 'seller.role.manager',
  catalog_editor: 'seller.role.catalog_editor',
  order_fulfiller: 'seller.role.order_fulfiller',
  viewer: 'seller.role.viewer',
  former_member: 'seller.stock.actor.former_member',
  staff: 'seller.stock.actor.staff',
  order: 'seller.stock.actor.order',
  system: 'seller.stock.actor.system',
}

// A delta with its sign, or a dash, read "no change", when it moved nothing.
function Signed({ delta }: { delta: number }) {
  if (delta !== 0) return <>{delta > 0 ? `+${delta}` : `${delta}`}</>
  return (
    <>
      <span aria-hidden="true">{t('seller.stock.no_change_mark')}</span>
      <span className="sr-only">{t('seller.stock.no_change_short')}</span>
    </>
  )
}

const who = (movement: StockMovement) =>
  t(ACTOR_LABEL[movement.actor] ?? 'seller.stock.actor.system')

function NoteAndRequest({ movement }: { movement: StockMovement }) {
  return (
    <>
      {movement.note && <span className="block wrap-anywhere">{movement.note}</span>}
      {movement.request_id && (
        <span className="text-muted-foreground block font-mono text-xs break-all">
          {t('seller.stock.request_id', { id: movement.request_id })}
        </span>
      )}
    </>
  )
}

const column = dataTableColumns<StockMovement>()

export const stockHistoryColumns = (): DataTableColumns<StockMovement> => [
  column.display({
    id: 'change',
    meta: { label: t('seller.stock.column.change'), phone: true, rowHeader: true },
    cell: ({ row: { original: movement } }) => (
      <>
        <span className="font-medium whitespace-normal">{movementWhat(movement)}</span>
        <span className="mt-1 block text-xs @2xl/table:hidden">
          <span className="text-muted-foreground block">{formatDateTime(movement.created_at)}</span>
          <span className="text-muted-foreground block">{who(movement)}</span>
          <NoteAndRequest movement={movement} />
        </span>
      </>
    ),
  }),
  column.display({
    id: 'when',
    meta: { label: t('seller.stock.column.when') },
    cell: ({ row }) => <DayAndClock iso={row.original.created_at} />,
  }),
  column.display({
    id: 'on_hand',
    meta: { label: t('seller.stock.column.on_hand'), end: true, phone: true },
    cell: ({ row }) => <Signed delta={row.original.on_hand_delta} />,
  }),
  column.display({
    id: 'reserved',
    meta: { label: t('seller.stock.column.reserved'), end: true, phone: true },
    cell: ({ row }) => <Signed delta={row.original.reserved_delta} />,
  }),
  column.display({
    id: 'who',
    meta: { label: t('seller.stock.column.who') },
    cell: ({ row }) => who(row.original),
  }),
  column.display({
    id: 'note',
    meta: { label: t('seller.stock.column.note') },
    cell: ({ row }) => (
      <div className="max-w-md min-w-48 whitespace-normal">
        <NoteAndRequest movement={row.original} />
      </div>
    ),
  }),
]
