import type { TabCounts } from '#modules/platform/table_query'

// The numbers on the tabs of a seller's table (`meta.status_counts`, docs/06 §6.2).
export function tabCountsJson<Tab extends string>(counts: TabCounts<Tab>) {
  const tabs = Object.keys(counts) as ('all' | Tab)[]
  return Object.fromEntries(
    tabs.map((tab) => [tab, { count: counts[tab].count, is_capped: counts[tab].isCapped }])
  ) as Record<'all' | Tab, { count: number; is_capped: boolean }>
}
