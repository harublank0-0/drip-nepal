/*
 * The days of Nepal's clock, as `YYYY-MM-DD`. Asia/Kathmandu is UTC+05:45 all year (no daylight
 * saving), so a day is always 24 hours and the arithmetic below is exact. Pure: the server's date
 * filters (docs/06 §3.3), the seller's sales figures (01 AC-FR-SHOP-017-6) and the browser share it.
 */
const KATHMANDU_OFFSET_MS = (5 * 60 + 45) * 60 * 1000

// The calendar day of a moment in Nepal.
export const kathmanduDayOf = (at: Date) =>
  new Date(at.getTime() + KATHMANDU_OFFSET_MS).toISOString().slice(0, 10)

// The hour of a moment on Nepal's clock, 0 to 23.
export const kathmanduHourOf = (at: Date) =>
  new Date(at.getTime() + KATHMANDU_OFFSET_MS).getUTCHours()

// The time of a moment on Nepal's clock, `13:05`.
export const kathmanduClockOf = (at: Date) =>
  new Date(at.getTime() + KATHMANDU_OFFSET_MS).toISOString().slice(11, 16)

/*
 * The instant a Kathmandu calendar day starts, `days` days after `day`: a range of days is the
 * half-open UTC range from the start of its first to the start of the day after its last.
 */
export function kathmanduDayStart(day: string, days = 0) {
  const [year, month, date] = day.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, date + days) - KATHMANDU_OFFSET_MS)
}

// The calendar day `days` after `day`, or before it when negative.
export function dayPlus(day: string, days: number) {
  const [year, month, date] = day.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, date + days)).toISOString().slice(0, 10)
}

// How many days a range has, both ends included.
export const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1
