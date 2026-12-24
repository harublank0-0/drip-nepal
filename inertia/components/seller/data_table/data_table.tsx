import type { ReactNode, RefCallback } from 'react'
import { useTable, type RowData } from '@tanstack/react-table'
import { ArrowDownIcon, ArrowUpDownIcon, ArrowUpIcon } from 'lucide-react'
import { sortNameOf, tableSortOf } from '@shared/ui/table_state'
import { cn } from '~/lib/utils'
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '~/components/ui/table'
import {
  dataTableFeatures,
  type DataTableColumns,
  type TableColumnMeta,
} from '~/components/seller/data_table/columns'

/*
 * The seller's data table (docs/08 §4.3 `DataTable`, §6.3, §7.2): TanStack Table for the columns,
 * the shadcn table for the look, and rows the server has already filtered, sorted and cut to one
 * page. It draws a table at every width: in a narrow place the columns marked `phone`, in a wider one
 * all but the hidden ones. The place is the page's `@container/table`, not the window: beside the
 * open sidebar a tablet has little more room than a phone. The tabs, search, filters and paging around it are the other files of this
 * folder, and `useTableVisits` is how they all ask for other rows.
 *
 * The region is the table's scroll container, named and focusable, so a keyboard reaches what is
 * out of view. A column that sorts has a button in its header and `aria-sort`; pressing it goes
 * from its first direction to the other, then back to the list's own order (`onSort(null)`).
 * While other rows are on their way the shown ones stay, faded, and the region is `aria-busy`:
 * nothing jumps, and nobody reads old rows as the answer. No row is clickable: its number or name is the link.
 *
 * Rows that belong together (`groups`: the variants of a product) stand in a body of their own,
 * under a header that names them for a screen reader too. A group may be empty: its header then
 * says what it says and nothing follows. A list with one order leaves `sort` and `onSort` out, and
 * none of its columns sorts.
 */
export type TableGroup<Row> = { id: string; header: ReactNode; rows: Row[] }

type TableRows<Row> =
  | { rows: Row[]; groups?: undefined }
  | { groups: TableGroup<Row>[]; rows?: undefined }

const narrowHidden = 'hidden @2xl/table:table-cell'

// Opaque, since the other columns pass under it: the header's and the hovered row's own tint, mixed.
const pinnedHead =
  '@2xl/table:sticky @2xl/table:end-0 bg-[color-mix(in_oklab,var(--muted)_50%,var(--background))]'
const pinnedCell =
  '@2xl/table:sticky @2xl/table:end-0 bg-background group-hover/row:bg-[color-mix(in_oklab,var(--muted)_50%,var(--background))]'

const cellClass = (meta: TableColumnMeta | undefined) =>
  cn(
    !meta?.phone && narrowHidden,
    '@max-2xl/table:px-1.5',
    // Words wrap in a narrow place, so the table never needs sideways scrolling there; a number stays whole.
    meta?.end ? 'text-end tabular-nums' : '@max-2xl/table:whitespace-normal'
  )

const hasId = (columns: { id?: string }[], id: string) => columns.some((column) => column.id === id)

export function DataTable<Row extends RowData>({
  label,
  columns,
  rows,
  groups,
  rowId,
  sort,
  onSort,
  hidden = [],
  busy,
  region,
}: {
  // Names the region and the table.
  label: string
  // Made once per page (`useMemo`), not on each render.
  columns: DataTableColumns<Row>
  rowId: (row: Row) => string
  // The sort in force, as the address names it (06 §6.3).
  sort?: string
  onSort?: (sort: string | null) => void
  // The ids of the columns not shown.
  hidden?: readonly string[]
  busy: boolean
  region: RefCallback<HTMLElement>
} & TableRows<Row>): ReactNode {
  // A sort without a column to show it, such as the stock table's own order, marks no header.
  const sorting =
    sort === undefined ? [] : [tableSortOf(sort)].filter(({ id }) => hasId(columns, id))
  const table = useTable({
    features: dataTableFeatures,
    columns,
    data: rows ?? groups.flatMap((group) => group.rows),
    getRowId: rowId,
    manualSorting: true,
    enableSorting: onSort !== undefined,
    enableMultiSort: false,
    state: {
      sorting,
      columnVisibility: Object.fromEntries(hidden.map((id) => [id, false])),
    },
    onSortingChange: (update) => {
      const [next] = typeof update === 'function' ? update(sorting) : update
      onSort?.(next ? sortNameOf(next) : null)
    },
  })

  const { rowsById } = table.getRowModel()
  const rowsOf = (shown: Row[]) =>
    shown.map((shownRow) => {
      const row = rowsById[rowId(shownRow)]
      return (
        <TableRow key={row.id} className="group/row">
          {row.getVisibleCells().map((cell) => {
            const meta = cell.column.columnDef.meta
            return meta?.rowHeader ? (
              <TableHead
                key={cell.id}
                scope="row"
                className={cn('h-auto py-2 font-normal', cellClass(meta))}
              >
                <table.FlexRender cell={cell} />
              </TableHead>
            ) : (
              <TableCell key={cell.id} className={cn(cellClass(meta), meta?.pinned && pinnedCell)}>
                <table.FlexRender cell={cell} />
              </TableCell>
            )
          })}
        </TableRow>
      )
    })

  return (
    <div
      ref={region}
      role="region"
      aria-label={label}
      aria-busy={busy}
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrolling table region is keyboard-focusable (docs/08 §6.3)
      tabIndex={0}
      className="focus-visible:ring-ring/50 overflow-x-auto rounded-md border outline-none focus-visible:ring-3"
    >
      {/* ui/table's Table adds its own scroll container, so the table element is written here. */}
      <table
        className={cn(
          'w-full caption-bottom text-sm transition-opacity @max-xs/table:text-xs motion-reduce:transition-none',
          // Only once the wait is noticeable, so a quick answer doesn't flicker.
          busy && 'opacity-60 delay-150'
        )}
      >
        <caption className="sr-only">{label}</caption>
        <TableHeader className="bg-muted/50">
          {table.getHeaderGroups().map((group) => (
            <TableRow key={group.id}>
              {group.headers.map((header) => {
                const { column } = header
                const meta = column.columnDef.meta
                const sorted = column.getIsSorted()
                if (!column.getCanSort()) {
                  return (
                    <TableHead
                      key={header.id}
                      scope="col"
                      className={cn(cellClass(meta), meta?.pinned && pinnedHead)}
                    >
                      <span className={cn(meta?.labelHidden && 'sr-only')}>{meta?.label}</span>
                    </TableHead>
                  )
                }
                const Icon =
                  sorted === 'asc'
                    ? ArrowUpIcon
                    : sorted === 'desc'
                      ? ArrowDownIcon
                      : ArrowUpDownIcon
                return (
                  <TableHead
                    key={header.id}
                    scope="col"
                    aria-sort={
                      sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : 'none'
                    }
                    className={cellClass(meta)}
                  >
                    <button
                      type="button"
                      className={cn(
                        'hover:bg-muted focus-visible:ring-ring/50 -mx-1.5 inline-flex h-11 items-center gap-1 rounded-md px-1.5 text-start outline-none focus-visible:ring-3 md:h-9 @2xl/table:-mx-2 @2xl/table:px-2',
                        meta?.end && 'flex-row-reverse'
                      )}
                      onClick={() => column.toggleSorting()}
                    >
                      {meta?.label}
                      <Icon
                        aria-hidden="true"
                        className={cn('size-3.5 shrink-0', !sorted && 'text-muted-foreground')}
                      />
                    </button>
                  </TableHead>
                )
              })}
            </TableRow>
          ))}
        </TableHeader>
        {groups ? (
          groups.map((group) => (
            <TableBody key={group.id} className="not-first-of-type:border-t">
              <TableRow className="bg-muted/50 hover:bg-muted/50">
                <TableHead
                  scope="rowgroup"
                  colSpan={table.getVisibleLeafColumns().length}
                  className="h-auto py-2 font-normal whitespace-normal @max-2xl/table:px-1.5"
                >
                  {group.header}
                </TableHead>
              </TableRow>
              {rowsOf(group.rows)}
            </TableBody>
          ))
        ) : (
          <TableBody>{rowsOf(rows)}</TableBody>
        )}
      </table>
    </div>
  )
}
