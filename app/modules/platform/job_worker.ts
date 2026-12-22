import type { JobWithMetadata, PgBoss } from 'pg-boss'

/*
 * How `node ace jobs:work` works one queue (docs/03 §9). `workers` ask for jobs independently of
 * each other, each every two seconds. A worker that takes one job alone also waits out those two
 * seconds after it, however short the job was, so a queue would get through about one job a second
 * for each two workers. With `together` above 1 a worker takes up to that many, runs them side by
 * side and, while a take comes back full, asks again at once (`burstWhenBatchFull`), so a burst is
 * worked off as fast as its jobs run and an empty queue is still asked only every two seconds.
 *
 * Each job ends by itself (`perJobResults`): one that throws is failed with its own error and
 * retried alone. The results of a take are written when its last job has returned, so a take that
 * outlasts the queue's `expireInSeconds`, or whose worker stops or dies before that, fails as a
 * whole, and then the retry of a job that had already finished finds nothing left to do, as every
 * handler is idempotent (ADR-0010).
 */
export async function workQueue(
  boss: PgBoss,
  queue: string,
  { workers, together }: { workers: number; together: number },
  work: (job: JobWithMetadata<object>) => Promise<unknown>
): Promise<void> {
  if (together === 1) {
    await boss.work(
      queue,
      { includeMetadata: true, localConcurrency: workers },
      async (jobs: JobWithMetadata<object>[]) => {
        for (const job of jobs) await work(job)
      }
    )
    return
  }
  await boss.work(
    queue,
    {
      includeMetadata: true,
      localConcurrency: workers,
      batchSize: together,
      burstWhenBatchFull: true,
      perJobResults: true,
    },
    (jobs: JobWithMetadata<object>[]) =>
      Promise.all(
        jobs.map(async (job) => {
          try {
            await work(job)
            return { id: job.id, status: 'completed' as const }
          } catch (error) {
            return { id: job.id, status: 'failed' as const, output: error }
          }
        })
      )
  )
}
