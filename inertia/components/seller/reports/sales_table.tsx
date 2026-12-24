import { useEffect, useRef, useState } from 'react'
import { Link } from '@adonisjs/inertia/react'
import { formatDay } from '@shared/format/date'
import { formatWorkspaceNPR } from '@shared/format/money'
import { REPORT_GROUPS, type ReportGroup } from '@shared/ui/sales_report'
import { t } from '~/lib/i18n'
import { Button } from '~/components/ui/button'
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from '~/components/ui/table'
import { spanText, type Day, type Money } from '~/components/seller/today/day_text'
import type { SalesTotals } from '~/components/seller/today/sales_figures'

/*
 * What the shop sold in each day, week or month of the period (docs/08 §2.5 `/reports`; 01
 * FR-SHOP-017), the latest first, with the period's own figures at the foot. A row opens the orders
 * it adds up: its days, its channel, and only those that count as a sale. One that sold nothing says
 * 0 and leads nowhere. The link fills its own cell and not the row: a table's row holds no overlay in
 * every browser. A phone has the units under the days, and no average.
 */
export type ReportRow = SalesTotals & {
  from: string
  to: string
  partial: boolean
}

const GROUP_LABEL: Record<ReportGroup, Parameters<typeof t>[0]> = {
  day: 'seller.reports.by.day',
  week: 'seller.reports.by.week',
  month: 'seller.reports.by.month',
}

// As many rows as a month has days: a longer list is one press away.
const FIRST_ROWS = 31

// A whole month goes by its name, "Dec 2026"; one that the period cuts, by its days.
const rowText = (row: ReportRow, by: ReportGroup) =>
  by === 'month' && !row.partial ? formatDay(row.from).replace(/^\d+ /, '') : spanText(row)

function Average({ of }: { of: Money | null }) {
  if (of !== null) return formatWorkspaceNPR(of.amount_minor)
  return (
    <>
      <span aria-hidden="true">{t('seller.today.no_average')}</span>
      <span className="sr-only">{t('seller.today.no_average_words')}</span>
    </>
  )
}

// Under the dates on a phone, whose table has no column for them.
function Units({ of }: { of: number }) {
  return (
    <span className="text-muted-foreground block text-xs font-normal md:hidden">
      {t('seller.reports.units', { count: of })}
    </span>
  )
}

export function SalesTable({
  shopSlug,
  day,
  by,
  rows,
  totals,
  onGroup,
}: {
  shopSlug: string
  day: Day
  by: ReportGroup
  rows: ReportRow[]
  totals: SalesTotals
  onGroup: (by: ReportGroup) => void
}) {
  const [all, setAll] = useState(false)
  const shown = all ? rows : rows.slice(0, FIRST_ROWS)
  // "Show all" goes when it is pressed, so the first row it brought takes its focus.
  const next = useRef<HTMLTableCellElement>(null)
  useEffect(() => {
    if (all) next.current?.focus()
  }, [all])
  const number = (count: number) => t('seller.today.number', { count })
  return (
    <section aria-labelledby="sales-heading" className="bg-card rounded-md border">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <h2 id="sales-heading" className="font-medium">
          {t('seller.reports.sales_heading')}
        </h2>
        <div role="group" aria-label={t('seller.reports.by_label')} className="flex gap-1">
          {REPORT_GROUPS.map((group) => (
            <Button
              key={group}
              type="button"
              variant={group === by ? 'secondary' : 'ghost'}
              aria-pressed={group === by}
              className="h-11 md:h-9"
              onClick={() => group !== by && onGroup(group)}
            >
              {t(GROUP_LABEL[group])}
            </Button>
          ))}
        </div>
      </div>
      <Table className="border-t">
        <caption className="sr-only">{t('seller.reports.sales_heading')}</caption>
        <TableHeader>
          <TableRow>
            <TableHead className="pl-4">{t('seller.reports.column.period')}</TableHead>
            <TableHead className="text-end">{t('seller.today.orders')}</TableHead>
            <TableHead className="hidden text-end md:table-cell">
              {t('seller.today.units')}
            </TableHead>
            <TableHead className="hidden text-end md:table-cell">
              {t('seller.today.average')}
            </TableHead>
            <TableHead className="pr-4 text-end">{t('seller.today.net_sales')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {shown.map((row, index) => (
            <TableRow key={row.from}>
              <TableHead
                scope="row"
                ref={index === FIRST_ROWS ? next : undefined}
                tabIndex={index === FIRST_ROWS ? -1 : undefined}
                className="h-auto p-0 font-normal whitespace-normal md:whitespace-nowrap"
              >
                {row.orders === 0 ? (
                  <span className="block py-3 pr-2 pl-4">
                    {rowText(row, by)}
                    <Units of={row.units} />
                  </span>
                ) : (
                  <Link
                    route="seller.orders"
                    routeParams={{ shopSlug }}
                    qs={{
                      sold: 'true',
                      from: row.from,
                      to: row.to,
                      ...(day.channel === null ? {} : { channel: day.channel }),
                    }}
                    className="hover:bg-accent block py-3 pr-2 pl-4"
                  >
                    <span className="text-link underline underline-offset-4">
                      {rowText(row, by)}
                    </span>
                    <Units of={row.units} />
                  </Link>
                )}
              </TableHead>
              <TableCell className="text-end tabular-nums">{number(row.orders)}</TableCell>
              <TableCell className="hidden text-end tabular-nums md:table-cell">
                {number(row.units)}
              </TableCell>
              <TableCell className="hidden text-end tabular-nums md:table-cell">
                <Average of={row.average_order} />
              </TableCell>
              <TableCell className="pr-4 text-end whitespace-nowrap tabular-nums">
                {formatWorkspaceNPR(row.net_sales.amount_minor)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
        <TableFooter>
          <TableRow>
            <TableHead scope="row" className="h-auto py-3 pl-4 whitespace-normal">
              {t('seller.reports.total')}
              <Units of={totals.units} />
            </TableHead>
            <TableCell className="text-end tabular-nums">{number(totals.orders)}</TableCell>
            <TableCell className="hidden text-end tabular-nums md:table-cell">
              {number(totals.units)}
            </TableCell>
            <TableCell className="hidden text-end tabular-nums md:table-cell">
              <Average of={totals.average_order} />
            </TableCell>
            <TableCell className="pr-4 text-end whitespace-nowrap tabular-nums">
              {formatWorkspaceNPR(totals.net_sales.amount_minor)}
            </TableCell>
          </TableRow>
        </TableFooter>
      </Table>
      {shown.length < rows.length && (
        <div className="border-t p-2">
          <Button
            type="button"
            variant="ghost"
            className="h-11 md:h-9"
            onClick={() => setAll(true)}
          >
            {t('seller.reports.show_all_rows', { count: rows.length })}
          </Button>
        </div>
      )}
    </section>
  )
}
