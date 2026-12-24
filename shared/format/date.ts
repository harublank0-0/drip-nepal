/*
 * The one date and time format of the UI (docs/08 §11.8): RFC 3339 UTC in,
 * Kathmandu time out (UTC+05:45, no daylight saving), with the zone always
 * passed, so the server (TZ=UTC) and the browser print the same text.
 *
 * `Intl` gives only the numbers of the Kathmandu date and time; the text
 * ("21 Nov 2026, 11:59 pm") is put together here. A locale's own pattern
 * (`en-IN`, `dateStyle: 'medium'`) differs between ICU versions, in its
 * separators, its spaces (U+202F before "pm" in newer ones) and its case, and
 * the server-rendered pages would then not match what the browser renders
 * (R1-S part 4g-i: the order-complete page is the first server-rendered one).
 */
const PARTS = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Asia/Kathmandu',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: 'numeric',
  hourCycle: 'h23',
})

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

// The day and the clock of a moment, for a place that sets them on two lines.
export function formatDayAndClock(iso: string) {
  const parts: Record<string, number> = {}
  for (const part of PARTS.formatToParts(new Date(iso))) {
    if (part.type !== 'literal') parts[part.type] = Number(part.value)
  }
  const hour = parts.hour % 24
  const clock = `${hour % 12 === 0 ? 12 : hour % 12}:${String(parts.minute).padStart(2, '0')}`
  return {
    day: `${parts.day} ${MONTHS[parts.month - 1]} ${parts.year}`,
    clock: `${clock} ${hour < 12 ? 'am' : 'pm'}`,
  }
}

export function formatDateTime(iso: string) {
  const { day, clock } = formatDayAndClock(iso)
  return `${day}, ${clock}`
}

// A calendar day as `YYYY-MM-DD`, which has no zone to turn, in the same words ("21 Nov 2026").
export function formatDay(day: string) {
  const [year, month, date] = day.split('-').map(Number)
  return `${date} ${MONTHS[month - 1]} ${year}`
}
