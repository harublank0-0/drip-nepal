import { useState } from 'react'
import { router } from '@inertiajs/react'
import { urlFor } from '~/client'
import { announce } from '~/lib/announce'
import { t } from '~/lib/i18n'
import { Field, FieldDescription, FieldLabel } from '~/components/ui/field'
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
 * default. The dates are Kathmandu days, each inclusive; a "to" before "from" is
 * refused by the server, and the page answers by dropping it (08 §7.2). The new
 * count is announced politely ("12 orders shown", 08 §7.4).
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

export function ShopOrderFilters({
  shopSlug,
  filters,
}: {
  shopSlug: string
  filters: ShopOrderFiltersState
}) {
  // The dates as typed, kept while a visit is in flight; the URL's dates replace them when they change.
  const [from, setFrom] = useState(filters.from ?? '')
  const [to, setTo] = useState(filters.to ?? '')
  const [seen, setSeen] = useState({ from: filters.from, to: filters.to })
  if (filters.from !== seen.from || filters.to !== seen.to) {
    setSeen({ from: filters.from, to: filters.to })
    setFrom(filters.from ?? '')
    setTo(filters.to ?? '')
  }

  function visit(next: ShopOrderFiltersState) {
    router.get(urlFor('seller.orders', { shopSlug }), filtersQuery(next), {
      preserveState: true,
      preserveScroll: true,
      replace: true,
      only: ['orders', 'filters'],
      onSuccess: (page) => {
        const listed = page.props.orders as { items: unknown[] }
        announce(t('seller.orders.shown', { count: listed.items.length }))
      },
    })
  }

  const newOrdersTab = filters.status === 'awaiting_acceptance'
  return (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <ChoiceField<StatusChoice>
        id="orders-status"
        label={t('seller.orders.filter_status')}
        value={(filters.status as StatusChoice | null) ?? 'all'}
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
          visit({ ...filters, status, sort: defaultSortOf(status) })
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
        onChange={(value) => visit({ ...filters, late: value === 'any' ? null : value === 'true' })}
      />
      <Field>
        <FieldLabel htmlFor="orders-from">{t('seller.orders.filter_from')}</FieldLabel>
        <Input
          id="orders-from"
          type="date"
          value={from}
          aria-describedby="orders-dates-help"
          className="h-11 text-base md:text-sm"
          onChange={(event) => {
            setFrom(event.target.value)
            visit({ ...filters, from: event.target.value || null })
          }}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor="orders-to">{t('seller.orders.filter_to')}</FieldLabel>
        <Input
          id="orders-to"
          type="date"
          value={to}
          min={from || undefined}
          aria-describedby="orders-dates-help"
          className="h-11 text-base md:text-sm"
          onChange={(event) => {
            setTo(event.target.value)
            visit({ ...filters, to: event.target.value || null })
          }}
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
          onChange={(value) => visit({ ...filters, sort: value })}
        />
      )}
    </div>
  )
}
