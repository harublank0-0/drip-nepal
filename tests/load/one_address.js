// A flood of messages from one address (T-PERF-001; docs/06 §9.1 `chat_guest_ip`): each request
// makes up another chat cookie, so only the limit of the network can stop it. The right answers are
// 401 for the first few of a minute and 429 for all the others, and nobody else should notice.
import { Rate } from 'k6/metrics'
import crypto from 'k6/crypto'
import encoding from 'k6/encoding'
import { FLOOD_ADDRESS, uuid, Visitor } from './visitor.js'

const limited = new Rate('flood_limited')

// The cookie of staging and production (docs/07 §3.2), with 32 random bytes that no browser was given.
const madeUpToken = () => encoding.b64encode(crypto.randomBytes(32), 'rawurl')

// A session of the flooder's own, so the CSRF check passes and the limit is what refuses.
export function flooder() {
  const visitor = new Visitor(FLOOD_ADDRESS)
  visitor.send('GET', '/', 'flood_start')
  return { ip: visitor.ip, cookie: visitor.cookie(), xsrf: visitor.xsrf() }
}

export function oneAddress({ flood }) {
  const cookie = `${flood.cookie}; __Host-dn_chat=${madeUpToken()}`
  const response = Visitor.known({ ...flood, cookie }).send(
    'POST',
    `/api/v1/conversations/${uuid()}/messages`,
    'flood',
    { body: { client_message_id: uuid(), body: 'Hello' }, expect: [401, 429] }
  )
  limited.add(response.status === 429)
}
