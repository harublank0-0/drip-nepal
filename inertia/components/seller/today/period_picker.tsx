import { useState } from 'react'
import { CalendarIcon, CheckIcon, ChevronDownIcon } from 'lucide-react'
import {
  SALES_CHANNEL_KEYS,
  SALES_PERIOD_MAX_DAYS,
  SALES_PERIODS,
  type SalesChannelKey,
  type SalesPeriodKey,
} from '@shared/ui/sales_period'
import { t } from '~/lib/i18n'
import { cn } from '~/lib/utils'
import { Button } from '~/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '~/components/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '~/components/ui/popover'
import { DateRangeForm } from '~/components/seller/data_table/table_filters'
import {
  CHANNEL_LABEL,
  PERIOD_LABEL,
  periodText,
  type Day,
} from '~/components/seller/today/day_text'

/*
 * The one date control of the seller's figures (docs/08 §2.5 root row): the named periods, then two
 * dates of the member's own, at most `maxDays` with both of them and none to come. The page
 * makes the visit; its address holds the choice, so it can be bookmarked and gone back to.
 */
export type PeriodChoice = { key: SalesPeriodKey; from?: string; to?: string }

const NAMED = SALES_PERIODS.filter((key) => key !== 'custom')

export function PeriodPicker({
  day,
  maxDays = SALES_PERIOD_MAX_DAYS,
  onChange,
}: {
  day: Day
  maxDays?: number
  onChange: (choice: PeriodChoice) => void
}) {
  const [open, setOpen] = useState(false)
  const choose = (choice: PeriodChoice) => {
    setOpen(false)
    onChange(choice)
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" className="h-11 md:h-9">
          <CalendarIcon aria-hidden="true" />
          <span className="sr-only">{t('seller.today.period_label')}</span>
          {periodText(day)}
          <ChevronDownIcon aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        collisionPadding={16}
        aria-label={t('seller.today.period_label')}
        className="w-72 animate-none! p-0"
      >
        <ul className="p-1">
          {NAMED.map((key) => (
            <li key={key}>
              <Button
                type="button"
                variant="ghost"
                aria-pressed={day.key === key}
                className="h-11 w-full justify-between font-normal md:h-9"
                onClick={() => choose({ key })}
              >
                {t(PERIOD_LABEL[key])}
                <CheckIcon aria-hidden="true" className={cn(day.key !== key && 'invisible')} />
              </Button>
            </li>
          ))}
        </ul>
        <div className="border-t p-4">
          <p className="mb-3 text-sm font-medium">{t('seller.today.period_custom')}</p>
          <DateRangeForm
            range={{ from: day.from, to: day.to }}
            limits={{ last: day.today, maxDays }}
            onApply={({ from, to }) => {
              if (from !== null && to !== null) choose({ key: 'custom', from, to })
            }}
          />
        </div>
      </PopoverContent>
    </Popover>
  )
}

const ALL = 'all'

export const channelText = (channel: SalesChannelKey | null) =>
  t(channel === null ? 'seller.today.channel.all' : CHANNEL_LABEL[channel])

export function ChannelPicker({
  channel,
  onChange,
}: {
  channel: SalesChannelKey | null
  onChange: (channel: SalesChannelKey | null) => void
}) {
  const label = channelText(channel)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" className="h-11 md:h-9">
          <span className="sr-only">{t('seller.today.channel_label')}</span>
          {label}
          <ChevronDownIcon aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60 animate-none!">
        <DropdownMenuRadioGroup
          value={channel ?? ALL}
          onValueChange={(value) =>
            onChange(SALES_CHANNEL_KEYS.find((known) => known === value) ?? null)
          }
        >
          <DropdownMenuRadioItem value={ALL} className="min-h-11 md:min-h-8">
            {t('seller.today.channel.all')}
          </DropdownMenuRadioItem>
          {SALES_CHANNEL_KEYS.map((key) => (
            <DropdownMenuRadioItem key={key} value={key} className="min-h-11 md:min-h-8">
              {t(CHANNEL_LABEL[key])}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
