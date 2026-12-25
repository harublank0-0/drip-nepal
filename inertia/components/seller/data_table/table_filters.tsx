import { useId, useRef, useState } from 'react'
import { CheckIcon, ChevronDownIcon, Columns3Icon, XIcon } from 'lucide-react'
import {
  dayRangeProblems,
  FIRST_DAY,
  LAST_DAY,
  type DayLimits,
  type DayProblem,
  type DayRange,
} from '@shared/ui/day_range'
import { formatDay } from '@shared/format/date'
import { t } from '~/lib/i18n'
import { cn } from '~/lib/utils'
import { Button } from '~/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '~/components/ui/dropdown-menu'
import { Field, FieldDescription, FieldLabel } from '~/components/ui/field'
import { Input } from '~/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '~/components/ui/popover'
import { FormFieldError } from '~/components/forms/form_field_error'
import { useControlSize } from '~/components/forms/control_size'

/*
 * The filter controls of a data table (docs/08 §7.2): a choice in a menu, a range of dates in a
 * panel, the columns menu, and the filters in use, each with a button that removes it. The filters
 * in use are the ones the server answered with, so the row never claims a filter that did not
 * apply. The menus close without animation: a closing layer would catch the next press outside it
 * (as `ChoiceField`).
 */
const trigger = 'h-11 font-normal md:h-9'
const menuItem = 'min-h-11 md:min-h-8'

// The radio value of "no filter"; no option of a filter is the empty string.
const ANY = ''

export function TableChoiceFilter<V extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: V | null
  options: { value: V; label: string }[]
  onChange: (value: V | null) => void
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" className={trigger}>
          {label}
          <ChevronDownIcon aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-44 animate-none!">
        <DropdownMenuRadioGroup
          value={value ?? ANY}
          onValueChange={(next) => onChange(next === ANY ? null : (next as V))}
        >
          <DropdownMenuRadioItem value={ANY} className={menuItem}>
            {t('seller.table.any')}
          </DropdownMenuRadioItem>
          {options.map((option) => (
            <DropdownMenuRadioItem key={option.value} value={option.value} className={menuItem}>
              {option.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

// A filter that is on or off, in one press. The tick says it is on without the colour.
export function TableToggleFilter({
  label,
  on,
  onChange,
}: {
  label: string
  on: boolean
  onChange: (on: boolean) => void
}) {
  return (
    <Button
      type="button"
      variant="outline"
      aria-pressed={on}
      className={cn(trigger, 'aria-pressed:border-foreground')}
      onClick={() => onChange(!on)}
    >
      {on && <CheckIcon aria-hidden="true" />}
      {label}
    </Button>
  )
}

/*
 * The sorts as a menu, where the table is narrow: most headers that sort are on columns it does not
 * show there, and a small screen never drops an action (08 §6.1). A table whose headers don't reach
 * every sort at its full width either keeps it `always`.
 */
export function TableSortMenu({
  sort,
  options,
  always = false,
  onChange,
}: {
  sort: string
  always?: boolean
  options: { value: string; label: string }[]
  onChange: (sort: string) => void
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          className={cn(trigger, !always && '@2xl/table:hidden')}
        >
          {t('seller.table.sort')}
          <ChevronDownIcon aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-56 animate-none!">
        <DropdownMenuRadioGroup value={sort} onValueChange={onChange}>
          {options.map((option) => (
            <DropdownMenuRadioItem key={option.value} value={option.value} className={menuItem}>
              {option.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

const PROBLEM: Record<DayProblem, Parameters<typeof t>[0]> = {
  incomplete: 'seller.table.dates_incomplete',
  too_early: 'seller.table.dates_too_early',
  before_from: 'seller.table.dates_before_from',
  missing: 'seller.table.dates_missing',
  not_yet: 'seller.table.dates_not_yet',
  too_long: 'seller.table.dates_too_long',
}

// The range as one phrase, for the filters in use; null when neither day is set.
export function dayRangeText({ from, to }: DayRange): string | null {
  if (from !== null && to !== null) {
    return t('seller.table.dates_between', { from: formatDay(from), to: formatDay(to) })
  }
  if (from !== null) return t('seller.table.dates_since', { day: formatDay(from) })
  if (to !== null) return t('seller.table.dates_until', { day: formatDay(to) })
  return null
}

export function TableDateFilter({
  range,
  onChange,
}: {
  range: DayRange
  onChange: (range: DayRange) => void
}) {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" className={trigger}>
          {t('seller.table.dates')}
          <ChevronDownIcon aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label={t('seller.table.dates')}
        className="animate-none! p-4"
      >
        {/* Mounted with the panel, so it always opens on the dates in force. */}
        <DateRangeForm
          range={range}
          onApply={(next) => {
            setOpen(false)
            onChange(next)
          }}
        />
      </PopoverContent>
    </Popover>
  )
}

// The two dates, for a table's filter and, with `limits`, for a period that needs them both.
export function DateRangeForm({
  range,
  limits,
  onApply,
}: {
  range: DayRange
  limits?: DayLimits
  onApply: (range: DayRange) => void
}) {
  const id = useId()
  const size = useControlSize()
  const [from, setFrom] = useState(range.from ?? '')
  const [to, setTo] = useState(range.to ?? '')
  const [problems, setProblems] = useState<ReturnType<typeof dayRangeProblems>>({
    from: null,
    to: null,
  })
  const inputs = { from: useRef<HTMLInputElement>(null), to: useRef<HTMLInputElement>(null) }

  function apply() {
    // A date that is only partly typed reads as an empty value; the input alone knows.
    const found = dayRangeProblems(
      { from, to },
      {
        from: inputs.from.current?.validity.badInput ?? false,
        to: inputs.to.current?.validity.badInput ?? false,
      },
      limits
    )
    setProblems(found)
    if (found.from !== null) inputs.from.current?.focus()
    else if (found.to !== null) inputs.to.current?.focus()
    else onApply({ from: from || null, to: to || null })
  }

  const day = (
    name: 'from' | 'to',
    label: string,
    value: string,
    setValue: (value: string) => void
  ) => {
    const problem = problems[name]
    const field = `${id}-${name}`
    return (
      <Field data-invalid={problem !== null || undefined}>
        <FieldLabel htmlFor={field}>{label}</FieldLabel>
        <Input
          ref={inputs[name]}
          id={field}
          type="date"
          value={value}
          min={FIRST_DAY}
          max={limits?.last ?? LAST_DAY}
          aria-invalid={problem !== null || undefined}
          aria-describedby={cn(`${id}-help`, problem !== null && `${field}-error`)}
          className={cn(size.box, size.text)}
          onChange={(event) => setValue(event.target.value)}
        />
        <FormFieldError
          id={`${field}-error`}
          messages={problem === null ? [] : [t(PROBLEM[problem], { days: limits?.maxDays ?? 0 })]}
        />
      </Field>
    )
  }

  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault()
        apply()
      }}
    >
      {day('from', t('seller.table.dates_from'), from, setFrom)}
      {day('to', t('seller.table.dates_to'), to, setTo)}
      <FieldDescription id={`${id}-help`}>{t('seller.table.dates_help')}</FieldDescription>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="h-11 md:h-9">
          {t('seller.table.dates_apply')}
        </Button>
        {!limits && (range.from !== null || range.to !== null) && (
          <Button
            type="button"
            variant="ghost"
            className="h-11 md:h-9"
            onClick={() => onApply({ from: null, to: null })}
          >
            {t('seller.table.dates_clear')}
          </Button>
        )}
      </div>
    </form>
  )
}

/*
 * Which columns show, from `md`: a phone's table has its own few. The menu stays open, so several
 * can be changed at once, and a column says it is hidden here, where it is brought back.
 */
export function TableColumnsMenu({
  columns,
  hidden,
  onChange,
}: {
  columns: { id: string; label: string }[]
  hidden: readonly string[]
  onChange: (hidden: string[]) => void
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          className={cn(trigger, 'hidden @2xl/table:inline-flex')}
        >
          <Columns3Icon aria-hidden="true" />
          {t('seller.table.columns')}
          <ChevronDownIcon aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52 animate-none!">
        <DropdownMenuLabel>{t('seller.table.columns_label')}</DropdownMenuLabel>
        {columns.map((column) => (
          <DropdownMenuCheckboxItem
            key={column.id}
            checked={!hidden.includes(column.id)}
            className={menuItem}
            onSelect={(event) => event.preventDefault()}
            onCheckedChange={(checked) =>
              onChange(checked ? hidden.filter((id) => id !== column.id) : [...hidden, column.id])
            }
          >
            {column.label}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export type ActiveFilter = { key: string; label: string; remove: () => void }

export function ActiveFilters({
  filters,
  onClear,
}: {
  filters: ActiveFilter[]
  onClear: () => void
}) {
  if (filters.length === 0) return null
  return (
    <div className="flex flex-wrap items-center gap-2">
      <ul aria-label={t('seller.table.active_filters')} className="flex flex-wrap gap-2">
        {filters.map((filter) => (
          <li key={filter.key}>
            <Button
              type="button"
              variant="secondary"
              aria-label={t('seller.table.remove_filter', { filter: filter.label })}
              className="h-11 max-w-full font-normal md:h-8"
              onClick={filter.remove}
            >
              <span className="truncate">{filter.label}</span>
              <XIcon aria-hidden="true" />
            </Button>
          </li>
        ))}
      </ul>
      <Button type="button" variant="ghost" className="h-11 md:h-8" onClick={onClear}>
        {t('seller.table.clear_filters')}
      </Button>
    </div>
  )
}
