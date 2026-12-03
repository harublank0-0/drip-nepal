import { useRef, useState } from 'react'
import { router } from '@inertiajs/react'
import { urlFor } from '~/client'
import { announce } from '~/lib/announce'
import { t } from '~/lib/i18n'
import { Field, FieldDescription, FieldError, FieldLabel } from '~/components/ui/field'
import { Input } from '~/components/ui/input'
import { ChoiceField } from '~/components/forms/choice_field'

/*
 * The filters of `/seller/{shopSlug}/orders` (docs/08 §7.2; 06 §6.3
 * `listShopOrders`; 02 J-12 step 2; R1-S part 6a): the status, whether the
 * delivery is late (05 §6.1), the placement dates and, on the new-orders tab
 * (`status=awaiting_acceptance`), the order. The URL is the state, with exactly
 * the operation's parameter names (`status`, `late`, `from`, `to`, `sort`): each
 * change visits the page again with a partial reload of the list, replacing the
 * history entry, so Back leaves the list instead of undoing each filter; the
 * cursor is dropped. A status change drops the sort, which then follows the new
 * status's default (`due_asc` on the new-orders tab, else `created_desc`), so a
 * sort the server refuses is never sent; `sort` is sent only when it is not that
 * default. A status the select does not offer (`awaiting_payment` typed into the
 * URL, which matches nothing) shows as "All statuses".
 *
 * The dates are Kathmandu days, each inclusive. Each visit carries the dates as
 * typed (this component's state), not the ones the last answer read, so a visit
 * still in flight never drops a date typed since. A date is committed when its
 * field loses focus or on Enter, never on each keystroke. What the server would
 * refuse (06 §6.3: a date that is not whole, a year before 2000, a "to" before
 * "from") is never sent: no visit is made, whatever changed, and the field says
 * why in its own message. A partly filled date input reports no value, so the
 * input's own `validity.badInput` says it is incomplete. When the URL's dates
 * change (a clear link, a redirect), the field whose date changed takes it. A
 * visit starts from the state the last visit sent while that visit is in flight,
 * so two quick changes both reach the list; and Enter followed by the blur it
 * causes sends one visit, not two. The new count is announced politely ("12
 * orders shown", 08 §7.4).
 *
 * `awaiting_payment` is not offered: the list never holds such a shop order (07
 * §5.2 rule 0).
 */
export type ShopOrderFiltersState = {
  status: string | null
  from: string | null
  to: string | null
  late: boolean | null
  sort: string
}

export const ORDER_STATUS_FILTERS = [
  'awaiting_acceptance',
  'accepted',
  'completed',
  'cancelled',
  'rejected',
] as const

type StatusChoice = (typeof ORDER_STATUS_FILTERS)[number] | 'all'
type LateChoice = 'any' | 'true' | 'false'
type SortChoice = 'due_asc' | 'created_desc'

const isStatusChoice = (status: string | null): status is StatusChoice =>
  (ORDER_STATUS_FILTERS as readonly (string | null)[]).includes(status)

// The sort a status lists by when the URL names none (06 §6.3).
export const defaultSortOf = (status: string | null) =>
  status === 'awaiting_acceptance' ? 'due_asc' : 'created_desc'

// The query string of a filter state, the operation's parameters only.
export function filtersQuery(state: ShopOrderFiltersState) {
  const query: Record<string, string> = {}
  if (state.status) query.status = state.status
  if (state.late !== null) query.late = String(state.late)
  if (state.from) query.from = state.from
  if (state.to) query.to = state.to
  if (state.sort !== defaultSortOf(state.status)) query.sort = state.sort
  return query
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/
// The first year `listShopOrders` takes (06 §6.3); the date inputs' bounds.
const FIRST_YEAR = 2000
const MIN_DATE = '2000-01-01'
const MAX_DATE = '9999-12-31'

type DateProblems = { from: string | null; to: string | null }

const NO_PROBLEMS: DateProblems = { from: null, to: null }

// One field's date as the server would read it; an empty field is no date and no problem,
// unless the input holds a partly typed date (`incomplete`).
function dateProblem(day: string, incomplete: boolean): string | null {
  if (incomplete) return t('seller.orders.date_invalid')
  if (day === '') return null
  if (!DATE_ONLY.test(day)) return t('seller.orders.date_invalid')
  if (Number(day.slice(0, 4)) < FIRST_YEAR) return t('seller.orders.date_too_early')
  return null
}

// Each field's message for what the server would refuse of the dates as typed.
function dateProblems(
  from: string,
  to: string,
  incomplete: { from: boolean; to: boolean }
): DateProblems {
  const fromProblem = dateProblem(from, incomplete.from)
  const toProblem = dateProblem(to, incomplete.to)
  // Both are `YYYY-MM-DD`, so the text order is the date order.
  const reversed = fromProblem === null && from !== '' && to !== '' && to < from
  return {
    from: fromProblem,
    to: toProblem ?? (reversed ? t('seller.orders.date_before_from') : null),
  }
}

export function ShopOrderFilters({
  shopSlug,
  filters,
}: {
  shopSlug: string
  filters: ShopOrderFiltersState
}) {
  // The dates as typed; each visit carries them. A date the URL changes replaces its own field only.
  const [from, setFrom] = useState(filters.from ?? '')
  const [to, setTo] = useState(filters.to ?? '')
  const [problems, setProblems] = useState<DateProblems>(NO_PROBLEMS)
  const [seen, setSeen] = useState({ from: filters.from, to: filters.to })
  const fromInput = useRef<HTMLInputElement>(null)
  const toInput = useRef<HTMLInputElement>(null)
  // The state the visit in flight sent, if any: the next change builds on it, not on the stale props.
  const inFlight = useRef<ShopOrderFiltersState | null>(null)
  if (filters.from !== seen.from || filters.to !== seen.to) {
    if (filters.from !== seen.from) setFrom(filters.from ?? '')
    if (filters.to !== seen.to) setTo(filters.to ?? '')
    setSeen({ from: filters.from, to: filters.to })
    setProblems(NO_PROBLEMS)
  }

  // Visits the list with `change` over the filters in force and the dates as typed, unless a date would be refused.
  function visit(change: Partial<ShopOrderFiltersState>) {
    const found = dateProblems(from, to, {
      from: fromInput.current?.validity.badInput ?? false,
      to: toInput.current?.validity.badInput ?? false,
    })
    setProblems(found)
    const problem = found.from ?? found.to
    if (problem !== null) {
      // Nothing is sent, so a select changed meanwhile goes back; say why. A date
      // field's own message is an alert already, so a date commit is not announced twice.
      if (Object.keys(change).length > 0) announce(problem)
      return
    }
    const next = { ...(inFlight.current ?? filters), from: from || null, to: to || null, ...change }
    inFlight.current = next
    const release = () => {
      if (inFlight.current === next) inFlight.current = null
    }
    router.get(urlFor('seller.orders', { shopSlug }), filtersQuery(next), {
      preserveState: true,
      preserveScroll: true,
      replace: true,
      only: ['orders', 'filters'],
      // However it ends; a later visit that replaced this one stays the base until it ends.
      onCancel: release,
      onError: release,
      onFinish: release,
      onSuccess: (page) => {
        const listed = page.props.orders as { items: unknown[] }
        announce(t('seller.orders.shown', { count: listed.items.length }))
      },
    })
  }

  // A date field lost focus or took Enter: the dates as typed, when they differ from the
  // list's and from those of the visit in flight (Enter, then the blur it causes).
  function commitDates() {
    const incomplete =
      (fromInput.current?.validity.badInput ?? false) ||
      (toInput.current?.validity.badInput ?? false)
    const base = inFlight.current ?? filters
    if (!incomplete && (from || null) === base.from && (to || null) === base.to) {
      setProblems(NO_PROBLEMS)
      return
    }
    visit({})
  }

  const onEnter = (event: { key: string }) => {
    if (event.key === 'Enter') commitDates()
  }

  const describedBy = (problem: string | null, errorId: string) =>
    problem === null ? 'orders-dates-help' : `orders-dates-help ${errorId}`

  const newOrdersTab = filters.status === 'awaiting_acceptance'
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <ChoiceField<StatusChoice>
        id="orders-status"
        label={t('seller.orders.filter_status')}
        value={isStatusChoice(filters.status) ? filters.status : 'all'}
        options={[
          { value: 'all', label: t('seller.orders.filter_all') },
          ...ORDER_STATUS_FILTERS.map((value) => ({
            value,
            label: t(`status.shop_order.${value}` as Parameters<typeof t>[0]),
          })),
        ]}
        triggerClassName="data-[size=default]:h-11 text-base md:text-sm"
        errors={[]}
        onChange={(value) => {
          const status = value === 'all' ? null : value
          visit({ status, sort: defaultSortOf(status) })
        }}
      />
      <ChoiceField<LateChoice>
        id="orders-late"
        label={t('seller.orders.filter_late')}
        value={filters.late === null ? 'any' : filters.late ? 'true' : 'false'}
        options={[
          { value: 'any', label: t('seller.orders.filter_late_any') },
          { value: 'true', label: t('seller.orders.filter_late_true') },
          { value: 'false', label: t('seller.orders.filter_late_false') },
        ]}
        triggerClassName="data-[size=default]:h-11 text-base md:text-sm"
        errors={[]}
        onChange={(value) => visit({ late: value === 'any' ? null : value === 'true' })}
      />
      <Field data-invalid={problems.from !== null || undefined}>
        <FieldLabel htmlFor="orders-from">{t('seller.orders.filter_from')}</FieldLabel>
        <Input
          ref={fromInput}
          id="orders-from"
          type="date"
          value={from}
          min={MIN_DATE}
          max={MAX_DATE}
          aria-invalid={problems.from !== null || undefined}
          aria-describedby={describedBy(problems.from, 'orders-from-error')}
          className="h-11 text-base md:text-sm"
          onChange={(event) => setFrom(event.target.value)}
          onBlur={commitDates}
          onKeyDown={onEnter}
        />
        <FieldError
          id="orders-from-error"
          errors={problems.from === null ? [] : [{ message: problems.from }]}
        />
      </Field>
      <Field data-invalid={problems.to !== null || undefined}>
        <FieldLabel htmlFor="orders-to">{t('seller.orders.filter_to')}</FieldLabel>
        <Input
          ref={toInput}
          id="orders-to"
          type="date"
          value={to}
          min={from || MIN_DATE}
          max={MAX_DATE}
          aria-invalid={problems.to !== null || undefined}
          aria-describedby={describedBy(problems.to, 'orders-to-error')}
          className="h-11 text-base md:text-sm"
          onChange={(event) => setTo(event.target.value)}
          onBlur={commitDates}
          onKeyDown={onEnter}
        />
        <FieldError
          id="orders-to-error"
          errors={problems.to === null ? [] : [{ message: problems.to }]}
        />
      </Field>
      <FieldDescription id="orders-dates-help" className="sm:col-span-2 lg:col-span-4">
        {t('seller.orders.filter_dates_help')}
      </FieldDescription>
      {newOrdersTab && (
        <ChoiceField<SortChoice>
          id="orders-sort"
          label={t('seller.orders.sort')}
          value={filters.sort as SortChoice}
          options={[
            { value: 'due_asc', label: t('seller.orders.sort_due_asc') },
            { value: 'created_desc', label: t('seller.orders.sort_created_desc') },
          ]}
          triggerClassName="data-[size=default]:h-11 text-base md:text-sm"
          errors={[]}
          onChange={(value) => visit({ sort: value })}
        />
      )}
    </div>
  )
}
