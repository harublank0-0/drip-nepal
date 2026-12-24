import { formatDayAndClock } from '@shared/format/date'

// A time on two lines, as tall as the rest of a table's row, so every column fits a small computer.
export function DayAndClock({ iso }: { iso: string }) {
  const { day, clock } = formatDayAndClock(iso)
  return (
    <time dateTime={iso}>
      {day} <span className="text-muted-foreground block text-xs">{clock}</span>
    </time>
  )
}
