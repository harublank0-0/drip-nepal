import { readFileSync } from 'node:fs'
import { test } from '@japa/runner'
import { SHIPMENT_EVENTS } from '#modules/orders/domain/shipment_event'
import { SHIPMENT_STATUSES } from '#modules/orders/domain/shipment_status'
import { deliveryStatusesAt } from '#modules/orders/domain/parcel_step'
import { DELIVERY_STEPS } from '#shared/orders/parcel_step'
import {
  defaultParcelSort,
  onParcelTab,
  PARCEL_TABS,
  shopParcelTableQuery,
  type ShopParcelTableState,
} from '#shared/ui/shop_parcel_table'
import { tableHref } from '#shared/ui/table_state'

/*
 * T-UI-106 (docs/08 §2.5 `/delivery`; docs/12 §9, workspace part V4a): the delivery page's address
 * and its words. What the list holds is T-ORD-120's.
 */
const read = (path: string) =>
  readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8').replaceAll(/\s+/g, ' ')

const START: ShopParcelTableState = { step: null, q: null, sort: 'updated_asc', limit: 25 }
const address = (state: ShopParcelTableState) => tableHref('/delivery', shopParcelTableQuery(state))

test.group('T-UI-106 the delivery page', () => {
  test('T-UI-106 the address holds what differs from the page as it opens', ({ assert }) => {
    assert.equal(address(START), '/delivery')
    assert.equal(
      address({ step: 'on_the_way', q: 'dn-zt', sort: 'updated_desc', limit: 50 }),
      '/delivery?step=on_the_way&q=dn-zt&sort=updated_desc&limit=50'
    )
    // The latest delivery is first there by itself.
    assert.equal(
      address({ ...START, step: 'delivered', sort: 'updated_desc' }),
      '/delivery?step=delivered'
    )
    assert.equal(
      address({ ...START, step: 'delivered', sort: 'updated_asc' }),
      '/delivery?step=delivered&sort=updated_asc'
    )
  })

  test('T-UI-106 a tab keeps the search and takes its own order', ({ assert }) => {
    const searched = { ...START, q: 'dn-zt', sort: 'updated_desc', limit: 50 }
    assert.deepEqual(onParcelTab(searched, 'to_pack'), {
      step: 'to_pack',
      q: 'dn-zt',
      sort: 'updated_asc',
      limit: 50,
    })
    assert.deepEqual(onParcelTab(searched, 'returned'), {
      step: 'returned',
      q: 'dn-zt',
      sort: 'updated_desc',
      limit: 50,
    })
    assert.deepEqual(onParcelTab({ ...searched, step: 'returned' }, 'all'), {
      step: null,
      q: 'dn-zt',
      sort: 'updated_asc',
      limit: 50,
    })
    assert.deepEqual(
      PARCEL_TABS.filter((tab) => defaultParcelSort(tab === 'all' ? null : tab) === 'updated_desc'),
      ['delivered', 'returned']
    )
  })

  test('T-UI-106 every status a parcel can have has one tab, but a cancelled booking', ({
    assert,
  }) => {
    for (const status of SHIPMENT_STATUSES) {
      const steps = DELIVERY_STEPS.filter((step) => deliveryStatusesAt(step).includes(status))
      assert.lengthOf(steps, status === 'cancelled' ? 0 : 1, status)
    }
  })

  test('T-UI-106 every event a live parcel can have is said in words', ({ assert }) => {
    const table = read('inertia/components/seller/shop_parcels_table.tsx')
    const labels = /EVENT_LABEL: Record<string, TextKey> = \{(.*?)\}/.exec(table)?.[1] ?? ''
    const named = [...labels.matchAll(/(\w+): 'seller\./g)].map((match) => match[1])
    assert.sameMembers(
      named,
      SHIPMENT_EVENTS.filter((event) => event !== 'cancelled')
    )
  })

  test('T-UI-106 the next step is the work list’s, but a parcel whose cancellation was asked for waits', ({
    assert,
  }) => {
    const table = read('inertia/components/seller/shop_parcels_table.tsx')
    assert.match(
      table,
      /if \(parcel\.cancel_requested_at !== null\) return t\('seller\.delivery\.await_cancel'\) const next = orderNextStep\(/
    )
  })

  test('T-UI-106 the work list opens the queue at the step it counted', ({ assert }) => {
    const list = read('inertia/components/seller/today/work_list.tsx')
    for (const step of [
      'to_pack',
      'ready_for_pickup',
      'booking_problem',
      'delivery_failed',
      'returning',
    ]) {
      assert.match(
        list,
        new RegExp(`${step}: \\{ [^}]*route: 'seller\\.delivery', qs: \\{ step: '${step}' \\}`),
        step
      )
    }
  })
})
