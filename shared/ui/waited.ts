/*
 * How long something has waited, in the largest unit that says it well: minutes below an hour,
 * hours below two days, then whole days, always rounded down. A clock that is ahead of the
 * server's is no wait at all.
 */
export type Waited = { unit: 'minutes' | 'hours' | 'days'; count: number }

export function waited(since: string, now: string): Waited {
  const minutes = Math.max(0, Math.floor((Date.parse(now) - Date.parse(since)) / 60_000))
  if (minutes < 60) return { unit: 'minutes', count: minutes }
  const hours = Math.floor(minutes / 60)
  return hours < 48
    ? { unit: 'hours', count: hours }
    : { unit: 'days', count: Math.floor(hours / 24) }
}
