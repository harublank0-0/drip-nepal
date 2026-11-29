/*
 * `items.map(run)` with at most `limit` calls in flight, the results in the
 * order of `items` (R1-S part 4e: the delivery fee of each shop of a quote may
 * call the courier, so a cart of many shops must not open one call, and one
 * chain of database reads, for each at once). Workers take the next item as
 * they finish. The first failure ends the run: no worker starts another item
 * after it; the failure is thrown at once, while calls already running finish unobserved.
 */
export async function mapBounded<T, R>(
  items: readonly T[],
  limit: number,
  run: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  let failed = false
  const worker = async () => {
    while (!failed && next < items.length) {
      const index = next++
      try {
        results[index] = await run(items[index], index)
      } catch (error) {
        failed = true
        throw error
      }
    }
  }
  const width = Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : 1
  const workers = Math.min(width, items.length)
  await Promise.all(Array.from({ length: workers }, worker))
  return results
}
