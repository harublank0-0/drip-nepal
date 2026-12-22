// One synthetic person of the load test, as a browser on its own client network (T-PERF-001). The
// staging cookies are `Secure` and the test speaks http, so the cookies are kept by hand. They stay
// in memory: nothing here writes one to a file or to the log.
import { cookieHeader, remember } from '../lighthouse_cart.mjs'
import { BASE } from './common.mjs'

const TIMEOUT_MS = 30_000

/*
 * Address number `n` of 198.18.0.0/20, a block for benchmarks (RFC 2544) that no real client has.
 * tests/load/visitor.js takes its addresses from the rest of 198.18.0.0/15.
 */
export const addressOf = (n) => `198.18.${(n >> 8) & 15}.${n & 255}`

export class Person {
  #jar = new Map()

  constructor(ip) {
    this.ip = ip
  }

  get cookie() {
    return cookieHeader(this.#jar)
  }

  // The value the API client sends as `X-XSRF-TOKEN` (docs/06 §2.5).
  get xsrf() {
    return decodeURIComponent(this.#jar.get('XSRF-TOKEN') ?? '')
  }

  get headers() {
    return { 'X-Forwarded-For': this.ip, 'Cookie': this.cookie, 'X-XSRF-TOKEN': this.xsrf }
  }

  // A request that must answer one of `statuses`; the error names the step, never a cookie.
  async send(method, path, { body, statuses = [200], accept = 'application/json' } = {}) {
    const response = await fetch(`${BASE}${path}`, {
      method,
      redirect: 'manual',
      headers: {
        ...this.headers,
        Accept: accept,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    remember(this.#jar, response)
    const text = await response.text()
    if (!statuses.includes(response.status)) {
      throw new Error(`T-PERF-001: ${method} ${path} answered ${response.status}`)
    }
    return text.startsWith('{') ? JSON.parse(text) : null
  }

  async signIn(email, password) {
    await this.send('GET', '/', { accept: 'text/html' })
    await this.send('POST', '/api/v1/auth/session', { body: { email, password } })
  }

  // What the load needs to act as this person.
  toJSON() {
    return { ip: this.ip, cookie: this.cookie, xsrf: this.xsrf }
  }
}
