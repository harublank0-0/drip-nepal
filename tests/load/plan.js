// The plan of the load test (T-PERF-001; docs/11 §13.1, docs/01 §8.2): what runs when, and the
// targets. All loads run through three phases together:
//
//   steady   MINUTES minutes   the launch load at ten times the launch figures
//   rush     2 minutes         RUSH times the steady page views, six times the orders
//   after    1 minute          the steady load again; the first half is `settle`
//
// Scenarios are tagged `kind` and `phase`, requests `step`, so each target is one tagged metric.

const whole = (text, fallback, min, max) => {
  const value = text ? Number(text) : fallback
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`T-PERF-001: ${text} is not a whole number from ${min} to ${max}`)
  }
  return value
}

export const RUSH = whole(__ENV.RUSH, 5, 1, 20)
export const MINUTES = whole(__ENV.MINUTES, 3, 2, 15)

const BROWSE_PER_S = 20
const STEADY_S = MINUTES * 60
const RUSH_S = 120
// The pages must be fast again this long after the rush.
const SETTLE_S = 30
const AFTER_S = 60
// The flood from one address starts in the steady phase, so its effect shows without the rush.
const FLOOD_BEFORE_S = 60

function scenario(kind, phase, exec, { rate, per = '1s', start, seconds, vus, most, tags = {} }) {
  return {
    executor: 'constant-arrival-rate',
    exec,
    rate,
    timeUnit: per,
    startTime: `${start}s`,
    duration: `${seconds}s`,
    preAllocatedVUs: vus,
    maxVUs: most,
    gracefulStop: '30s',
    tags: { kind, phase, ...tags },
  }
}

// One scenario per phase for a load that has a rate of its own in the rush.
function phased(kind, exec, { steady, rush, per, vus, most }) {
  const common = { per, vus, most }
  const at = (phase, rate, start, seconds) =>
    scenario(kind, phase, exec, { ...common, rate, start, seconds })
  return {
    [`${kind}_steady`]: at('steady', steady, 0, STEADY_S),
    [`${kind}_rush`]: at('rush', rush, STEADY_S, RUSH_S),
    [`${kind}_after`]: at('after', steady, STEADY_S + RUSH_S, AFTER_S),
  }
}

const browse = (phase, start, seconds, times = 1, tags = {}) =>
  scenario('browse', phase, 'browse', {
    rate: BROWSE_PER_S * times,
    start,
    seconds,
    vus: 40 * times,
    // A page that takes 6 seconds in the rush still leaves a visitor for the next one.
    most: 120 * times,
    tags,
  })

export const scenarios = {
  browse_steady: browse('steady', 0, STEADY_S - FLOOD_BEFORE_S, 1, { flood: 'off' }),
  browse_steady_flood: browse('steady', STEADY_S - FLOOD_BEFORE_S, FLOOD_BEFORE_S, 1, {
    flood: 'on',
  }),
  browse_rush: browse('rush', STEADY_S, RUSH_S, RUSH),
  browse_settle: browse('settle', STEADY_S + RUSH_S, SETTLE_S),
  browse_after: browse('after', STEADY_S + RUSH_S + SETTLE_S, AFTER_S - SETTLE_S),
  // One iteration is a burst of ten guests, so 10 orders a minute, then 60.
  ...phased('orders', 'orders', { steady: 1, rush: 6, per: '1m', vus: 4, most: 12 }),
  ...phased('chat', 'chatSend', { steady: 5, rush: 5, vus: 10, most: 100 }),
  ...phased('chat_pages', 'chatPages', { steady: 2, rush: 2, vus: 20, most: 100 }),
  // It runs through the end of `steady` and all of `rush`, so its phase has a name of its own.
  flood: scenario('flood', 'flood', 'oneAddress', {
    rate: 50,
    start: STEADY_S - FLOOD_BEFORE_S,
    seconds: FLOOD_BEFORE_S + RUSH_S,
    vus: 50,
    most: 300,
  }),
}

// The targets. Whatever breaks one of these fails the run (scripts/load/check_run.mjs).
const targets = {
  // NFR-PERF-003, and the pages after the rush.
  'http_req_duration{kind:browse,phase:steady}': ['p(95)<=300'],
  'http_req_failed{kind:browse,phase:steady}': ['rate<0.01'],
  'http_req_duration{kind:browse,phase:after}': ['p(95)<=300'],
  // Every load and phase: a 5xx is an error, but for the documented 503 `SERVICE_BUSY` (docs/06 §5.2).
  'server_errors': ['count==0'],
  'http_req_duration{step:place_order}': ['p(95)<=800'],
  'http_req_failed{kind:orders}': ['rate<0.01'],
  'orders_wrong': ['count==0'],
  'http_req_duration{step:chat_send}': ['p(95)<=300'],
  'http_req_failed{kind:chat}': ['rate<0.01'],
  'http_req_failed{kind:chat_pages}': ['rate<0.01'],
  // The flood is refused: a few 401 a minute, then 429.
  'flood_limited': ['rate>0.9'],
  // The inbox was read again as the page it is.
  'checks': ['rate>0.99'],
}

export const PAGES = ['home', 'men', 'listing', 'search', 'product', 'cart']
const PHASES = ['steady', 'rush', 'after']

/*
 * k6 keeps the numbers of a tagged metric only when a threshold names it, so the ones the summary
 * shows without a target get a threshold that always holds.
 */
const reported = {}
const report = (metric, always) => {
  if (!(metric in targets)) reported[metric] = [always]
}
const reportRequests = (tags) => {
  report(`http_req_duration{${tags}}`, 'max>=0')
  report(`http_req_failed{${tags}}`, 'rate>=0')
}
for (const phase of [...PHASES, 'settle']) reportRequests(`kind:browse,phase:${phase}`)
for (const flood of ['off', 'on']) reportRequests(`kind:browse,flood:${flood}`)
for (const page of PAGES) {
  for (const phase of ['steady', 'rush']) reportRequests(`step:${page},phase:${phase}`)
}
for (const step of ['add_to_cart', 'quote', 'place_order', 'chat_send']) {
  reportRequests(`step:${step}`)
  for (const phase of PHASES) reportRequests(`step:${step},phase:${phase}`)
}
for (const step of ['inbox', 'inbox_reload', 'messages', 'flood']) {
  reportRequests(`step:${step}`)
}
for (const kind of ['browse', 'orders', 'chat', 'chat_pages', 'flood']) {
  for (const metric of ['server_errors', 'busy_answers', 'unanswered']) {
    report(`${metric}{kind:${kind}}`, 'count>=0')
  }
}
for (const name of Object.keys(scenarios)) {
  report(`dropped_iterations{scenario:${name}}`, 'count>=0')
}

export const thresholds = { ...targets, ...reported }
// Which metrics decide, for scripts/load/check_run.mjs.
export const targetNames = Object.keys(targets)
