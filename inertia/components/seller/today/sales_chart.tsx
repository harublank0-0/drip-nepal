import { useState, type KeyboardEvent, type PointerEvent } from 'react'
import { formatRupees, formatWorkspaceNPR } from '@shared/format/money'
import { salesScale, salesSlots, salesTicks, type SalesSlot } from '@shared/ui/sales_period'
import { t } from '~/lib/i18n'
import { cn } from '~/lib/utils'
import { Button } from '~/components/ui/button'
import {
  slotFigures,
  slotText,
  slotTick,
  type Day,
  type Money,
} from '~/components/seller/today/day_text'

/*
 * Net sales by the hour of one day, or by the day of a longer period (docs/08 §2.5; 01
 * FR-SHOP-017): one series of columns, so no legend. The line above it says where the most was
 * sold, and, while a column is chosen, that column's exact figures.
 *
 * The plot is one control, a slider over its columns: the pointer or a finger chooses the column
 * under it, the arrow keys, Home and End walk them, and a screen reader hears each one's figures.
 * Every figure is in a table too, behind "Show as a table". Hours still to come have no column.
 */
export type SalesBucket = { at: string; orders: number; units: number; net_sales: Money }

export function SalesChart({ day, buckets }: { day: Day; buckets: SalesBucket[] }) {
  const [chosen, setChosen] = useState<string | null>(null)
  const [asTable, setAsTable] = useState(false)
  const slots = salesSlots(
    { span: day, by: day.by, running: day.running },
    buckets.map((bucket) => ({ ...bucket, netSalesMinor: bucket.net_sales.amount_minor })),
    new Date(day.read_at)
  )
  const past = slots.filter((slot) => !slot.ahead)
  const most = past.reduce((best, slot) => (slot.netSalesMinor > best.netSalesMinor ? slot : best))
  const scale = salesScale(most.netSalesMinor)
  const top = scale[scale.length - 1]
  // The chosen column goes with its period: another period has no such hour or day.
  const active = past.find((slot) => slot.at === chosen) ?? null
  const label = t(day.by === 'hour' ? 'seller.today.chart_by_hour' : 'seller.today.chart_by_day')

  const choose = (index: number) =>
    setChosen(past[Math.min(Math.max(index, 0), past.length - 1)].at)

  function onPointer(event: PointerEvent<HTMLDivElement>) {
    const box = event.currentTarget.getBoundingClientRect()
    choose(Math.floor(((event.clientX - box.left) / box.width) * slots.length))
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const at = active === null ? past.length - 1 : past.indexOf(active)
    const next = {
      ArrowLeft: at - 1,
      ArrowDown: at - 1,
      ArrowRight: at + 1,
      ArrowUp: at + 1,
      // A week of days, or six hours.
      PageDown: at - (day.by === 'hour' ? 6 : 7),
      PageUp: at + (day.by === 'hour' ? 6 : 7),
      Home: 0,
      End: past.length - 1,
    }[event.key]
    if (next === undefined) return
    event.preventDefault()
    choose(next)
  }

  const summary =
    most.netSalesMinor === 0
      ? t(day.key === 'today' ? 'seller.today.chart_none_today' : 'seller.today.chart_none')
      : t('seller.today.chart_most', {
          when: slotText(most.at),
          amount: formatWorkspaceNPR(most.netSalesMinor),
        })
  const spoken = active ?? past[past.length - 1]

  return (
    <section aria-labelledby="chart-heading" className="bg-card rounded-md border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="chart-heading" className="font-medium">
          {label}
        </h2>
        <Button
          type="button"
          variant="ghost"
          className="-me-2.5 h-11 md:h-9"
          aria-expanded={asTable}
          onClick={() => setAsTable(!asTable)}
        >
          {t(asTable ? 'seller.today.chart_hide_table' : 'seller.today.chart_as_table')}
        </Button>
      </div>
      <p className="text-muted-foreground min-h-10 text-sm tabular-nums sm:min-h-5">
        {active ? (
          <>
            <span className="text-foreground font-medium">{slotText(active.at)}</span>{' '}
            {slotFigures(active)}
          </>
        ) : (
          summary
        )}
      </p>
      <div className="mt-4 flex gap-2 text-xs">
        <div
          aria-hidden="true"
          className="text-muted-foreground relative h-44 w-14 shrink-0 text-end tabular-nums"
        >
          {scale.map((step) => (
            <span
              key={step}
              className="absolute end-0 translate-y-1/2 whitespace-nowrap"
              style={{ bottom: `${(step / top) * 100}%` }}
            >
              {formatRupees(step)}
            </span>
          ))}
        </div>
        <div className="min-w-0 flex-1">
          <div
            role="slider"
            tabIndex={0}
            aria-label={label}
            aria-orientation="horizontal"
            aria-valuemin={1}
            aria-valuemax={past.length}
            aria-valuenow={past.indexOf(spoken) + 1}
            aria-valuetext={t('seller.today.slot_spoken', {
              when: slotText(spoken.at),
              figures: slotFigures(spoken),
            })}
            className="focus-visible:ring-ring relative flex h-44 touch-pan-y items-end outline-none focus-visible:ring-2 focus-visible:ring-offset-4"
            onKeyDown={onKeyDown}
            onPointerDown={onPointer}
            onPointerMove={onPointer}
            onPointerLeave={(event) => {
              // A finger that lifts leaves its column chosen, to be read.
              if (event.pointerType === 'mouse') setChosen(null)
            }}
            onBlur={() => setChosen(null)}
          >
            {scale.map((step) => (
              <span
                key={step}
                className={cn(
                  'pointer-events-none absolute inset-x-0 border-t',
                  step === 0 && 'border-foreground/40'
                )}
                style={{ bottom: `${(step / top) * 100}%` }}
              />
            ))}
            {slots.map((slot) => (
              <Column key={slot.at} slot={slot} top={top} chosen={slot === active} />
            ))}
          </div>
          <Ticks slots={slots} />
        </div>
      </div>
      {asTable && <FiguresTable label={label} slots={past} by={day.by} />}
    </section>
  )
}

function Column({ slot, top, chosen }: { slot: SalesSlot; top: number; chosen: boolean }) {
  return (
    <span className="pointer-events-none relative flex h-full min-w-0 flex-1 items-end justify-center px-px">
      {chosen && <span className="bg-accent absolute inset-0 -z-0" />}
      {slot.netSalesMinor > 0 && (
        <span
          className={cn(
            'bg-chart-1 relative min-h-0.5 w-full max-w-6 rounded-t-[4px] forced-colors:bg-[CanvasText]',
            chosen && 'bg-foreground forced-colors:bg-[Highlight]'
          )}
          style={{ height: `${(slot.netSalesMinor / top) * 100}%` }}
        />
      )}
    </span>
  )
}

// The names under the columns: under the middle of its column when each column has one, else from
// the column's start, so the first is not cut off.
function Ticks({ slots }: { slots: SalesSlot[] }) {
  const { each, ticks } = salesTicks(slots.length)
  return (
    <div aria-hidden="true" className="text-muted-foreground relative mt-1 h-4">
      {ticks.map(({ index, wideOnly }) => (
        <span
          key={index}
          className={cn(
            'absolute whitespace-nowrap',
            each && '-translate-x-1/2',
            wideOnly && 'max-sm:hidden'
          )}
          style={{ left: `${((index + (each ? 0.5 : 0)) / slots.length) * 100}%` }}
        >
          {slotTick(slots[index].at)}
        </span>
      ))}
    </div>
  )
}

function FiguresTable({
  label,
  slots,
  by,
}: {
  label: string
  slots: SalesSlot[]
  by: 'hour' | 'day'
}) {
  return (
    <div
      role="region"
      aria-label={label}
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrolling table region is keyboard-focusable (docs/08 §6.3)
      tabIndex={0}
      className="mt-4 max-h-80 overflow-auto border-t text-sm"
    >
      <table className="w-full tabular-nums">
        <thead className="bg-card text-muted-foreground sticky top-0 text-start">
          <tr>
            <th scope="col" className="py-2 pe-3 text-start font-medium">
              {t(by === 'hour' ? 'seller.today.column_hour' : 'seller.today.column_day')}
            </th>
            <th scope="col" className="py-2 pe-3 text-end font-medium">
              {t('seller.today.net_sales')}
            </th>
            <th scope="col" className="py-2 pe-3 text-end font-medium">
              {t('seller.today.orders')}
            </th>
            <th scope="col" className="py-2 text-end font-medium">
              {t('seller.today.units')}
            </th>
          </tr>
        </thead>
        <tbody>
          {slots.map((slot) => (
            <tr key={slot.at} className="border-t">
              <th scope="row" className="py-2 pe-3 text-start font-normal">
                {slotText(slot.at)}
              </th>
              <td className="py-2 pe-3 text-end whitespace-nowrap">
                {formatWorkspaceNPR(slot.netSalesMinor)}
              </td>
              <td className="py-2 pe-3 text-end">{slot.orders}</td>
              <td className="py-2 text-end">{slot.units}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
