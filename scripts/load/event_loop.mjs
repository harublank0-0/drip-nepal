// How late the web process's event loop runs during the load test (T-PERF-001). One process renders
// the pages and holds every live-update stream, so a long render delays them all (docs/11 §13).
//
// scripts/load/start_app.sh loads this file before the app (`NODE_OPTIONS=--import=…`). It writes
// one JSON line every 5 seconds, which scripts/load/summary.mjs reads from the container's log. A
// sample is the time between two ticks of a 10 ms timer, so 10 ms are taken off.
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { isMainThread } from 'node:worker_threads'

const RESOLUTION_MS = 10
const EVERY_MS = 5_000

if (isMainThread) {
  const delay = monitorEventLoopDelay({ resolution: RESOLUTION_MS })
  const late = (nanoseconds) =>
    Math.max(0, Math.round((nanoseconds / 1e6 - RESOLUTION_MS) * 10) / 10)
  delay.enable()
  setInterval(() => {
    const line = {
      event: 'load.event_loop',
      time: Date.now(),
      p50_ms: late(delay.percentile(50)),
      p99_ms: late(delay.percentile(99)),
      max_ms: late(delay.max),
    }
    delay.reset()
    process.stdout.write(`${JSON.stringify(line)}\n`)
  }, EVERY_MS).unref()
}
