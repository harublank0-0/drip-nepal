// T-PERF-001: the load test of docs/11 §13, for k6. scripts/load/run_load.sh runs it against the
// production image, on the data of scripts/load/seed.ts; .github/workflows/load.yml runs them all.
//   plan.js         when each load runs, and the targets
//   browse.js       people who look at pages
//   orders.js       bursts of guests who order, more than one variant's stock allows
//   chat.js         messages, the shops' inbox and the guests' chats
//   one_address.js  a flood from one address
import http from 'k6/http'
import { flooder } from './one_address.js'
import { MINUTES, RUSH, scenarios, targetNames, thresholds } from './plan.js'

export { browse } from './browse.js'
export { chatPages, chatSend } from './chat.js'
export { oneAddress } from './one_address.js'
export { orders } from './orders.js'

export const options = {
  scenarios,
  thresholds,
  // A burst sends its ten requests at the same moment (docs/11 §13.1).
  batch: 10,
  batchPerHost: 10,
  discardResponseBodies: true,
  summaryTrendStats: ['count', 'med', 'p(95)', 'p(99)', 'max'],
}

export function setup() {
  const answer = http.get(__ENV.PEOPLE_URL, { responseType: 'text' })
  if (answer.status !== 200) throw new Error(`the people of the test answered ${answer.status}`)
  return { people: JSON.parse(answer.body), flood: flooder() }
}

// The numbers only: `data.setup_data` holds the cookies of the synthetic people.
export function handleSummary({ metrics, state }) {
  const summary = {
    plan: { minutes: MINUTES, rush: RUSH },
    seconds: Math.round(state.testRunDurationMs / 1000),
    targets: targetNames,
    metrics,
  }
  return { [__ENV.SUMMARY_FILE]: JSON.stringify(summary, null, 2) }
}
