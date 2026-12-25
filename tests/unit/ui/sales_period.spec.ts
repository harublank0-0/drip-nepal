import { readFileSync } from 'node:fs'
import { test } from '@japa/runner'
import { SALES_CHANNELS } from '#modules/orders/queries'
import {
  dayPlus,
  daysBetween,
  kathmanduDayOf,
  kathmanduDayStart,
  kathmanduHourOf,
} from '#shared/format/kathmandu'
import { orderNextStep } from '#shared/ui/order_next_step'
import {
  SALES_CHANNEL_KEYS,
  salesChange,
  salesPeriod,
  salesScale,
  salesSlots,
  salesTicks,
  SALES_PERIOD_MAX_DAYS,
  type SalesChange,
  type SalesPeriod,
} from '#shared/ui/sales_period'
import { waited } from '#shared/ui/waited'

/*
 * T-UI-102 (docs/10 §6; 01 FR-SHOP-017; docs/12 §9, workspace part V2b): the periods of the
 * seller's first page on Nepal's clock (UTC+05:45), what each is held against, and what the page
 * works out from the figures. A Nepal day starts at 18:15 UTC of the day before.
 */
const at = (iso: string) => new Date(iso)
// 24 December, 5:20 pm in Nepal.
const NOW = at('2026-12-24T11:35:00Z')

const told = ({ span, window, previous }: SalesPeriod) => ({
  span: `${span.from}/${span.to}`,
  window: `${window.from.toISOString()}/${window.before.toISOString()}`,
  previous: `${previous.span.from}/${previous.span.to}`,
  previousWindow: `${previous.window.from.toISOString()}/${previous.window.before.toISOString()}`,
})

test.group('T-UI-102 Nepal days', () => {
  test('T-UI-102 the day and its hour turn at midnight in Nepal, not in UTC', ({ assert }) => {
    assert.equal(kathmanduDayOf(at('2026-12-23T18:14:59.999Z')), '2026-12-23')
    assert.equal(kathmanduDayOf(at('2026-12-23T18:15:00Z')), '2026-12-24')
    assert.equal(kathmanduHourOf(at('2026-12-23T18:14:59.999Z')), 23)
    assert.equal(kathmanduHourOf(at('2026-12-23T18:15:00Z')), 0)
    assert.deepEqual(kathmanduDayStart('2026-12-24'), at('2026-12-23T18:15:00Z'))
    assert.deepEqual(kathmanduDayStart('2026-12-31', 1), at('2026-12-31T18:15:00Z'))
  })

  test('T-UI-102 days are counted over months, years and a leap day', ({ assert }) => {
    assert.equal(dayPlus('2026-12-31', 1), '2027-01-01')
    assert.equal(dayPlus('2028-03-01', -1), '2028-02-29')
    assert.equal(daysBetween('2026-12-24', '2026-12-24'), 1)
    assert.equal(daysBetween('2026-12-30', '2027-01-02'), 4)
  })
})

test.group('T-UI-102 the periods', () => {
  test('T-UI-102 today is held against yesterday through the same time', ({ assert }) => {
    const today = salesPeriod('today', NOW)
    assert.deepEqual(told(today), {
      span: '2026-12-24/2026-12-24',
      window: '2026-12-23T18:15:00.000Z/2026-12-24T11:35:00.000Z',
      previous: '2026-12-23/2026-12-23',
      previousWindow: '2026-12-22T18:15:00.000Z/2026-12-23T11:35:00.000Z',
    })
    assert.equal(today.by, 'hour')
    assert.isTrue(today.running)
    assert.isTrue(today.previous.throughSameTime)
  })

  test('T-UI-102 yesterday is a whole day held against a whole day', ({ assert }) => {
    const yesterday = salesPeriod('yesterday', NOW)
    assert.deepEqual(told(yesterday), {
      span: '2026-12-23/2026-12-23',
      window: '2026-12-22T18:15:00.000Z/2026-12-23T18:15:00.000Z',
      previous: '2026-12-22/2026-12-22',
      previousWindow: '2026-12-21T18:15:00.000Z/2026-12-22T18:15:00.000Z',
    })
    assert.isFalse(yesterday.running)
    assert.isFalse(yesterday.previous.throughSameTime)
  })

  test('T-UI-102 the last 7 days hold today, and are held against the 7 before', ({ assert }) => {
    const week = salesPeriod('last_7_days', NOW)
    assert.deepEqual(told(week), {
      span: '2026-12-18/2026-12-24',
      window: '2026-12-17T18:15:00.000Z/2026-12-24T11:35:00.000Z',
      previous: '2026-12-11/2026-12-17',
      previousWindow: '2026-12-10T18:15:00.000Z/2026-12-17T11:35:00.000Z',
    })
    assert.equal(week.by, 'day')
  })

  test('T-UI-102 this month is held against the month before through the same day and time', ({
    assert,
  }) => {
    assert.deepEqual(told(salesPeriod('this_month', NOW)), {
      span: '2026-12-01/2026-12-24',
      window: '2026-11-30T18:15:00.000Z/2026-12-24T11:35:00.000Z',
      previous: '2026-11-01/2026-11-24',
      previousWindow: '2026-10-31T18:15:00.000Z/2026-11-24T11:35:00.000Z',
    })
  })

  test('T-UI-102 a day the month before does not have takes all of that month', ({ assert }) => {
    const period = salesPeriod('this_month', at('2026-12-31T11:35:00Z'))
    assert.deepEqual(period.previous.span, { from: '2026-11-01', to: '2026-11-30' })
    assert.deepEqual(period.previous.window.before, at('2026-11-30T18:15:00Z'))
    assert.isFalse(period.previous.throughSameTime)
    // The last day of November has its like in October, which goes on after it.
    const november = salesPeriod('this_month', at('2026-11-30T11:35:00Z'))
    assert.deepEqual(november.previous.span, { from: '2026-10-01', to: '2026-10-30' })
    assert.isTrue(november.previous.throughSameTime)
  })

  test('T-UI-102 chosen days are held against as many just before', ({ assert }) => {
    const past = salesPeriod('custom', NOW, { from: '2026-12-01', to: '2026-12-03' })
    assert.deepEqual(told(past), {
      span: '2026-12-01/2026-12-03',
      window: '2026-11-30T18:15:00.000Z/2026-12-03T18:15:00.000Z',
      previous: '2026-11-28/2026-11-30',
      previousWindow: '2026-11-27T18:15:00.000Z/2026-11-30T18:15:00.000Z',
    })
    const one = salesPeriod('custom', NOW, { from: '2026-12-24', to: '2026-12-24' })
    assert.deepEqual(told(one), told(salesPeriod('today', NOW)))
    assert.equal(one.by, 'hour')
  })

  test('T-UI-102 just after midnight the day has begun and holds nothing yet', ({ assert }) => {
    const { span, window } = salesPeriod('today', at('2026-12-23T18:15:00Z'))
    assert.equal(span.from, '2026-12-24')
    assert.deepEqual(window.from, window.before)
  })
})

test.group('T-UI-102 the chart', () => {
  test('T-UI-102 a day has its 24 hours, those to come marked, and each sale in its own', ({
    assert,
  }) => {
    const sold = { at: '2026-12-24T09', orders: 2, units: 3, netSalesMinor: 450000 }
    const slots = salesSlots(salesPeriod('today', NOW), [sold], NOW)
    assert.lengthOf(slots, 24)
    assert.deepEqual(slots[9], { ...sold, ahead: false })
    assert.deepEqual(slots[8], {
      at: '2026-12-24T08',
      orders: 0,
      units: 0,
      netSalesMinor: 0,
      ahead: false,
    })
    // It is 5:20 pm: the hour from 5 has begun, the one from 6 has not.
    assert.deepEqual(
      slots.filter((slot) => slot.ahead).map((slot) => slot.at),
      ['18', '19', '20', '21', '22', '23'].map((hour) => `2026-12-24T${hour}`)
    )
    assert.isFalse(salesSlots(salesPeriod('yesterday', NOW), [], NOW).some((slot) => slot.ahead))
  })

  test('T-UI-102 a longer period has every day of it, today included', ({ assert }) => {
    const slots = salesSlots(salesPeriod('last_7_days', NOW), [], NOW)
    assert.deepEqual(
      slots.map((slot) => slot.at),
      ['18', '19', '20', '21', '22', '23', '24'].map((day) => `2026-12-${day}`)
    )
    assert.isFalse(slots.some((slot) => slot.ahead))
  })

  test('T-UI-102 the scale has few round steps of whole rupees and holds the highest column', ({
    assert,
  }) => {
    assert.deepEqual(salesScale(0), [0, 100])
    assert.deepEqual(salesScale(1), [0, 100])
    assert.deepEqual(salesScale(1245000), [0, 500000, 1000000, 1500000])
    assert.deepEqual(salesScale(2000000), [0, 500000, 1000000, 1500000, 2000000])
    for (let highest = 1; highest < 10 ** 12; highest = Math.ceil(highest * 1.37)) {
      const steps = salesScale(highest)
      assert.isTrue(steps.every((step) => Number.isSafeInteger(step) && step % 100 === 0))
      assert.isAtLeast(steps[steps.length - 1], highest)
      assert.isBelow(steps[steps.length - 2], highest)
      assert.isAtMost(steps.length, 5)
    }
  })

  test('T-UI-102 the names under the columns fit: at most four on a phone, seven elsewhere', ({
    assert,
  }) => {
    const shown = (columns: number) => {
      const { each, ticks } = salesTicks(columns)
      return {
        each,
        wide: ticks.map((tick) => tick.index),
        phone: ticks.filter((tick) => !tick.wideOnly).map((tick) => tick.index),
      }
    }
    assert.deepEqual(shown(24), { each: false, wide: [0, 6, 12, 18], phone: [0, 6, 12, 18] })
    assert.deepEqual(shown(7), { each: true, wide: [0, 1, 2, 3, 4, 5, 6], phone: [0, 2, 4, 6] })
    assert.deepEqual(shown(3), { each: true, wide: [0, 1, 2], phone: [0, 1, 2] })
    for (let columns = 2; columns <= SALES_PERIOD_MAX_DAYS; columns++) {
      const { wide, phone } = shown(columns)
      assert.isAtMost(wide.length, 7, `${columns} columns`)
      assert.isAtMost(phone.length, 4, `${columns} columns`)
      // A name is some 36 px wide: a phone's plot has 232 px, a wider screen's 500 and more.
      const room = (names: number[]) =>
        names.map((index, place) => ((names[place + 1] ?? columns) - index) / columns)
      assert.isAtLeast(500 * Math.min(...room(wide)), 48, `${columns} columns`)
      assert.isAtLeast(232 * Math.min(...room(phone).slice(0, -1)), 48, `${columns} columns`)
    }
  })
})

test.group('T-UI-102 how a figure moved', () => {
  test('T-UI-102 {now} against {before}')
    .with([
      { now: 150, before: 100, change: { kind: 'percent', up: true, by: 50 } },
      { now: 50, before: 100, change: { kind: 'percent', up: false, by: 50 } },
      { now: 0, before: 100, change: { kind: 'percent', up: false, by: 100 } },
      { now: 100, before: 100, change: { kind: 'same' } },
      { now: 0, before: 0, change: { kind: 'same' } },
      // Nothing before it: a percentage of nothing says nothing, so the amount itself.
      { now: 1245000, before: 0, change: { kind: 'amount', up: true, by: 1245000 } },
      // It moved, so it is never "0%".
      { now: 100001, before: 100000, change: { kind: 'percent', up: true, by: 1 } },
      { now: null, before: 100, change: { kind: 'none' } },
      { now: 100, before: null, change: { kind: 'none' } },
    ])
    .run(({ assert }, { now, before, change }) => {
      assert.deepEqual(salesChange(now, before), change as SalesChange)
    })
})

test.group('T-UI-102 what an order and its wait are told as', () => {
  const order = (status: string, parcel: string | null, cash = 'awaiting_collection') =>
    orderNextStep({
      status,
      shipment_status: parcel,
      payment: { method: 'cod', status: cash },
    })

  test('T-UI-102 the next step of an order', ({ assert }) => {
    assert.equal(order('awaiting_acceptance', null), 'confirm')
    assert.equal(order('accepted', 'pending'), 'to_pack')
    assert.equal(order('accepted', 'packed'), 'ready_for_pickup')
    assert.equal(order('accepted', 'booking_failed'), 'booking_problem')
    assert.equal(order('accepted', 'out_for_delivery'), 'on_the_way')
    assert.equal(order('accepted', 'delivery_failed'), 'delivery_failed')
    assert.equal(order('accepted', 'returning'), 'returning')
    assert.equal(order('accepted', 'delivered'), 'record_cash')
    assert.isNull(order('accepted', 'delivered', 'collected'))
    // A finished order asks for nothing, whatever its parcel's last state.
    assert.isNull(order('completed', 'delivered'))
    assert.isNull(order('cancelled', 'pending'))
    assert.isNull(order('accepted', 'a state nobody knows'))
  })

  test('T-UI-102 a wait is told in the unit that says it, rounded down', ({ assert }) => {
    const since = (iso: string) => waited(iso, NOW.toISOString())
    assert.deepEqual(since('2026-12-24T11:34:30Z'), { unit: 'minutes', count: 0 })
    assert.deepEqual(since('2026-12-24T10:35:01Z'), { unit: 'minutes', count: 59 })
    assert.deepEqual(since('2026-12-24T10:35:00Z'), { unit: 'hours', count: 1 })
    assert.deepEqual(since('2026-12-22T11:35:01Z'), { unit: 'hours', count: 47 })
    assert.deepEqual(since('2026-12-22T11:35:00Z'), { unit: 'days', count: 2 })
    // A clock behind the server's.
    assert.deepEqual(since('2026-12-24T12:00:00Z'), { unit: 'minutes', count: 0 })
  })

  test('T-UI-102 the page knows every channel the server counts by', ({ assert }) => {
    assert.deepEqual([...SALES_CHANNEL_KEYS], [...SALES_CHANNELS])
  })
})

test.group('T-UI-102 the page', () => {
  const read = (path: string) =>
    readFileSync(new URL(`../../../inertia/${path}`, import.meta.url), 'utf8')

  test('T-UI-102 the page reads itself again as a poll, and only while it is shown', ({
    assert,
  }) => {
    const hook = read('hooks/use_quiet_reload.ts')
    // The member's own "Update now" counts as theirs; the timer's read does not (07 §3.4).
    assert.include(hook, "...(byMember ? {} : { headers: { 'X-Poll': '1' } })")
    assert.include(hook, "document.visibilityState === 'visible' && Date.now() - lastAsked")
    // Counted from when it asked, not from an answer: one that fails waits its minute too.
    assert.match(hook, /asked\.current = false\n\s+lastAsked = Date\.now\(\)/)
  })

  test('T-UI-102 what is not recorded says so and is never a number', ({ assert }) => {
    const card = read('components/seller/today/cash_card.tsx')
    assert.match(
      card,
      /'seller\.today\.cash\.owed', 'seller\.today\.cash\.last_payout'[\s\S]*?<dd>\{t\('seller\.today\.cash\.unavailable'\)\}<\/dd>/
    )
    assert.include(card, "t('seller.today.cash.why')")
  })
})
