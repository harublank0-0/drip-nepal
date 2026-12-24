import {
  columnVisibilityFeature,
  createColumnHelper,
  metaHelper,
  rowSortingFeature,
  tableFeatures,
  type ColumnDef,
  type RowData,
} from '@tanstack/react-table'

/*
 * What a column of a data table says about itself (docs/08 §4.3 `DataTable`, §7.2), and the parts
 * of TanStack Table the tables use: which columns show, and which one sorts. Sorting, filtering
 * and paging are the server's (06 §6.2, §6.3), so no row model for them is loaded.
 */
export type TableColumnMeta = {
  // The column's name, from the catalog: its header, and its entry in "Columns".
  label: string
  // Only screen readers get the header (the row's actions).
  labelHidden?: boolean
  // Numbers and money, set against the end of the column (08 §6.3).
  end?: boolean
  // Shown on a phone too. The rest shows from `md`: a phone's table holds what fits 320 px (08 §6.3).
  phone?: boolean
  // Stays in view at the end of the table while the other columns scroll under it: the row's actions.
  pinned?: boolean
  // This cell names its row (WCAG 1.3.1). One column of a table has it.
  rowHeader?: boolean
}

export const dataTableFeatures = tableFeatures({
  rowSortingFeature,
  columnVisibilityFeature,
  columnMeta: metaHelper<TableColumnMeta>(),
})

export type DataTableFeatures = typeof dataTableFeatures

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- each column has a value type of its own; this is the library's own type for a list of them
export type DataTableColumns<Row extends RowData> = ColumnDef<DataTableFeatures, Row, any>[]

export const dataTableColumns = <Row extends RowData>() =>
  createColumnHelper<DataTableFeatures, Row>()
