import { test } from '@japa/runner'
import { formatDateTime, formatDayAndClock } from '#shared/format/date'

/*
 * T-UI-020, the date part (docs/08 §11.8): UTC in, Kathmandu time out
 * (UTC+05:45), whatever the process's own zone. 18:15 UTC is midnight in
 * Kathmandu, so the date changes there. The text is built from the numbers
 * alone, so it is the same in every ICU version: plain spaces, lower-case
 * "am"/"pm", minutes in two digits (R1-S part 4g-i).
 */
test.group('T-UI-020 Kathmandu dates', () => {
  test('T-UI-020 the Kathmandu day starts at 18:15 UTC', ({ assert }) => {
    assert.equal(formatDateTime('2026-11-21T18:14:00Z'), '21 Nov 2026, 11:59 pm')
    assert.equal(formatDateTime('2026-11-21T18:15:00Z'), '22 Nov 2026, 12:00 am')
  })

  test('T-UI-020 a timestamp with microseconds formats in Kathmandu time', ({ assert }) => {
    assert.equal(formatDateTime('2026-01-05T06:30:00.123456Z'), '5 Jan 2026, 12:15 pm')
  })

  test('T-UI-020 the day and the clock on two lines are the same Kathmandu time', ({ assert }) => {
    assert.deepEqual(formatDayAndClock('2026-11-21T18:15:00Z'), {
      day: '22 Nov 2026',
      clock: '12:00 am',
    })
  })

  test('T-UI-020 morning, noon and a one-digit minute, with plain spaces only', ({ assert }) => {
    assert.equal(formatDateTime('2026-07-14T03:00:00Z'), '14 Jul 2026, 8:45 am')
    assert.equal(formatDateTime('2026-03-01T06:20:00Z'), '1 Mar 2026, 12:05 pm')
    assert.equal(formatDateTime('2026-12-31T05:59:00Z'), '31 Dec 2026, 11:44 am')
    assert.notMatch(formatDateTime('2026-11-21T18:14:00Z'), /[^\x20-\x7E]/)
  })
})
