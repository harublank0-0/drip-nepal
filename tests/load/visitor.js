// A person on the web, for the k6 scripts of the load test (T-PERF-001). The app runs with staging
// settings, so its cookies are `Secure`, and k6 would not send them over http: they are kept here
// and sent by hand. Each person has a client network of their own, sent as X-Forwarded-For, because
// the rate limits stay on (docs/06 §9.1).
import http from 'k6/http'
import { Counter } from 'k6/metrics'

export const BASE = __ENV.BASE_URL || 'http://127.0.0.1:3333'

const serverErrors = new Counter('server_errors')
const busyAnswers = new Counter('busy_answers')
const unanswered = new Counter('unanswered')

export const pick = (items) => items[Math.floor(Math.random() * items.length)]
const below = (n) => Math.floor(Math.random() * n)

/*
 * Addresses for benchmarks (RFC 2544, 198.18.0.0/15), which no real client has. Visitors of pages
 * take 198.19.0.0/16 and buyers 198.18.16.0/20; scripts/load/person.mjs has 198.18.0.0/20.
 */
export const pageAddress = () => `198.19.${below(256)}.${1 + below(254)}`
export const buyerAddress = () => `198.18.${16 + below(16)}.${1 + below(254)}`
export const FLOOD_ADDRESS = '198.18.32.1'

export function uuid() {
  const hex = (length) => Array.from({ length }, () => below(16).toString(16)).join('')
  return `${hex(8)}-${hex(4)}-4${hex(3)}-8${hex(3)}-${hex(12)}`
}

// The body of an answer that was asked for as text, or null.
export function jsonOf(response) {
  try {
    return JSON.parse(response.body)
  } catch {
    return null
  }
}

export const codeOf = (response) => (jsonOf(response) || {}).code

/*
 * Counts what the run is judged on. A 503 `SERVICE_BUSY` is the documented answer of an app that
 * sheds load (docs/06 §5.2). Page bodies are not kept, so a page's 503 counts as that answer when
 * it says when to come back.
 */
function count(response) {
  if (response.status === 0) unanswered.add(1)
  if (response.status < 500) return
  const busy =
    response.status === 503 &&
    (response.body ? codeOf(response) === 'SERVICE_BUSY' : 'Retry-After' in response.headers)
  if (busy) busyAnswers.add(1)
  else serverErrors.add(1)
}

export class Visitor {
  constructor(ip) {
    this.ip = ip
    this.cookies = {}
  }

  // One of the people of scripts/load/streams.mjs, who is signed in or in a chat already.
  static known(person) {
    const visitor = new Visitor(person.ip)
    visitor.held = person
    return visitor
  }

  cookie() {
    if (this.held) return this.held.cookie
    return Object.keys(this.cookies)
      .map((name) => `${name}=${this.cookies[name]}`)
      .join('; ')
  }

  xsrf() {
    if (this.held) return this.held.xsrf
    return decodeURIComponent(this.cookies['XSRF-TOKEN'] || '')
  }

  // A request as `http.batch` takes it. `step` names it in the results; `expect` are its right answers.
  request(method, path, step, { body = null, headers = {}, expect = [200], text = false } = {}) {
    const sent = { 'X-Forwarded-For': this.ip, ...headers }
    const cookie = this.cookie()
    if (cookie) sent.Cookie = cookie
    if (method === 'POST') {
      sent['Accept'] = 'application/json'
      sent['Content-Type'] = 'application/json'
      sent['X-XSRF-TOKEN'] = this.xsrf()
    }
    return {
      method,
      url: `${BASE}${path}`,
      body: body === null ? null : JSON.stringify(body),
      params: {
        headers: sent,
        // A jar of its own for each request, so k6 adds no cookie to the ones above.
        jar: new http.CookieJar(),
        redirects: 0,
        timeout: '30s',
        responseType: text || method === 'POST' ? 'text' : 'none',
        responseCallback: http.expectedStatuses(...expect),
        tags: { step, name: step },
      },
    }
  }

  // Takes the cookies of an answer, as sent, and counts it.
  take(response) {
    count(response)
    if (this.held) return response
    for (const name of Object.keys(response.cookies || {})) {
      const value = response.cookies[name][0].value
      if (value === '') delete this.cookies[name]
      else this.cookies[name] = value
    }
    return response
  }

  perform({ method, url, body, params }) {
    return this.take(http.request(method, url, body, params))
  }

  send(...request) {
    return this.perform(this.request(...request))
  }
}

// One request of each visitor at the same moment; `ask` gives a visitor's request.
export function together(visitors, ask) {
  const responses = http.batch(visitors.map((visitor, at) => ask(visitor, at)))
  return visitors.map((visitor, at) => visitor.take(responses[at]))
}
