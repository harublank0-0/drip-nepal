import { useId } from 'react'
import { ChevronLeftIcon, ChevronRightIcon } from 'lucide-react'
import { pageSizes, PAGE_SIZES } from '@shared/ui/table_state'
import { t } from '~/lib/i18n'
import { Button } from '~/components/ui/button'
import { useControlSize } from '~/components/forms/control_size'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '~/components/ui/select'

/*
 * Below a data table (docs/08 §7.2; 06 §6.2): how many rows the filters leave, the page size, and
 * Previous and Next. There are no page numbers: new rows would move them while they are read, and
 * a cursor never repeats or skips a row that way. What a short list has no use for is left out.
 */
export type TableMeta = {
  limit: number
  next_cursor: string | null
  prev_cursor: string | null
  total: number
  total_is_capped: boolean
}

export function TableFooter({
  meta,
  total,
  sizeLabel = t('seller.table.page_size'),
  onLimit,
  onTurn,
}: {
  meta: TableMeta
  // "132 orders", from the page: each list has its own noun.
  total: string
  // What the page size counts, when a row is not what the list pages by.
  sizeLabel?: string
  onLimit: (limit: number) => void
  onTurn: (cursor: string) => void
}) {
  const size = useControlSize()
  const sizeLabelId = useId()
  const { limit, next_cursor: next, prev_cursor: previous } = meta
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 text-sm">
      <p className="tabular-nums">{total}</p>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
        {(meta.total > PAGE_SIZES[0] || limit !== PAGE_SIZES[0]) && (
          <div className="flex items-center gap-2">
            <span id={sizeLabelId} className="text-muted-foreground">
              {sizeLabel}
            </span>
            <Select value={String(limit)} onValueChange={(value) => onLimit(Number(value))}>
              <SelectTrigger aria-labelledby={sizeLabelId} className={size.trigger}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="animate-none!">
                {pageSizes(limit).map((choice) => (
                  <SelectItem key={choice} value={String(choice)}>
                    {String(choice)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
        {(previous !== null || next !== null) && (
          <nav aria-label={t('seller.table.pages')} className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              className="h-11 md:h-9"
              disabled={previous === null}
              onClick={() => previous !== null && onTurn(previous)}
            >
              <ChevronLeftIcon aria-hidden="true" />
              {t('seller.table.previous')}
            </Button>
            <Button
              type="button"
              variant="outline"
              className="h-11 md:h-9"
              disabled={next === null}
              onClick={() => next !== null && onTurn(next)}
            >
              {t('seller.table.next')}
              <ChevronRightIcon aria-hidden="true" />
            </Button>
          </nav>
        )}
      </div>
    </div>
  )
}
