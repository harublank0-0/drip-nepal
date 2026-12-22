// The people of the chat load and their 200 open pages (T-PERF-001; docs/06 §2.5, ADR-0021). k6 has
// no event stream client, so this script holds the streams:
//   - it signs in the accounts and the shops' members, and starts the guests' chats over the API;
//   - it opens one stream per customer of the 100 live chats and five per shop member, each
//     following its own channel, as the pages do;
//   - it gives k6 the people over http on this machine (`/people`), so no cookie is ever in a file;
//   - on SIGTERM it writes `out/streams.json`: how many streams opened and dropped, and when the
//     signal of each message reached each side. IDs and times only.
import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { createServer, get } from 'node:http'
import { BASE, loadFile, outFile, PEOPLE_PORT, readJson } from './common.mjs'
import { addressOf, Person } from './person.mjs'

const TABS_PER_MEMBER = 5
const AT_ONCE = 8

const seed = readJson(loadFile('seed.json'))
const password = process.env.LOAD_ACCOUNT_PASSWORD
if (!seed || !password) throw new Error('T-PERF-001: run the seed first, and pass accounts.env')

let addresses = 0
const newPerson = () => new Person(addressOf(++addresses))

const report = { asked: 0, opened: 0, dropped: [], receipts: {} }
const open = new Set()
let stopping = false

// Runs `work` over `items`, a few at a time: the seed's people arrive, they are not the rush.
async function eachOf(items, work) {
  const queue = [...items]
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      for (let item = queue.shift(); item !== undefined; item = queue.shift()) await work(item)
    })
  )
}

// Keeps the first and the last time a message's signal reached a page of `side`, and how often.
function received(messageId, side) {
  const now = Date.now()
  const sides = (report.receipts[messageId] ??= {})
  const seen = (sides[side] ??= { count: 0, first: now, last: now })
  seen.count += 1
  seen.last = now
}

function readEvents(response, side) {
  let rest = ''
  response.setEncoding('utf8')
  response.on('data', (chunk) => {
    rest += chunk
    const lines = rest.split('\n')
    rest = lines.pop()
    for (const line of lines) {
      if (!line.startsWith('data:')) continue
      let payload
      try {
        payload = JSON.parse(line.slice(5)).payload
      } catch {
        continue
      }
      if (payload?.type === 'message') received(payload.message_id, side)
    }
  })
}

// One open page: a stream, and the channel it follows once the server holds the stream.
async function openPage(person, channel, side) {
  report.asked += 1
  const uid = randomUUID()
  await new Promise((resolve, reject) => {
    const request = get(
      `${BASE}/__transmit/events?uid=${uid}`,
      { agent: false, headers: { ...person.headers, Accept: 'text/event-stream' } },
      (response) => {
        if (response.statusCode !== 200) {
          response.resume()
          reject(new Error(`T-PERF-001: a stream was answered ${response.statusCode}`))
          return
        }
        open.add(request)
        report.opened += 1
        readEvents(response, side)
        response.on('close', () => {
          open.delete(request)
          if (!stopping) report.dropped.push({ side, at: Date.now() })
        })
        resolve()
      }
    )
    request.on('error', reject)
  })
  await person.send('POST', '/__transmit/subscribe', { body: { uid, channel }, statuses: [204] })
}

async function guestChat(shop, number) {
  const person = newPerson()
  await person.send('GET', '/', { accept: 'text/html' })
  // The first call of the chat window: a 401 that gives the browser its chat cookie (docs/07 §3.2).
  await person.send('GET', '/api/v1/conversations', { statuses: [401] })
  const started = await person.send('POST', '/api/v1/conversations', {
    statuses: [201],
    body: {
      shop_slug: shop.slug,
      entry_point: 'product',
      item: { type: 'product', product_public_id: shop.product_public_id },
      client_message_id: randomUUID(),
      body: 'Namaste, is this one ready to send today?',
      guest: {
        name: `Load guest ${number}`,
        email: `load-guest-${number}@example.com`,
        age_confirmed: true,
      },
    },
  })
  return { id: started.data.conversation_id, shop: shop.slug, guest: true, person }
}

async function accountChat(shop, account) {
  const person = newPerson()
  await person.signIn(account.email, password)
  return { id: account.conversation_id, shop: shop.slug, guest: false, person }
}

async function gather() {
  const chats = []
  const shops = seed.shops.map((shop) => ({ slug: shop.slug, id: shop.id, members: [] }))
  const work = []
  let guests = 0
  for (const [at, shop] of seed.shops.entries()) {
    for (const account of shop.accounts) {
      work.push(async () => chats.push(await accountChat(shop, account)))
    }
    for (let n = 0; n < shop.guests; n++) {
      const number = ++guests
      work.push(async () => chats.push(await guestChat(shop, number)))
    }
    for (const email of shop.members) {
      work.push(async () => {
        const person = newPerson()
        await person.signIn(email, password)
        shops[at].members.push(person)
      })
    }
  }
  await eachOf(work, (step) => step())

  const pages = chats.map(
    (chat) => () => openPage(chat.person, `chat/conversations/${chat.id}`, 'customer')
  )
  for (const shop of shops) {
    for (const member of shop.members) {
      for (let tab = 0; tab < TABS_PER_MEMBER; tab++) {
        pages.push(() => openPage(member, `chat/shops/${shop.id}`, 'shop'))
      }
    }
  }
  await eachOf(pages, (page) => page())
  return { shops, chats }
}

let people = null
const server = createServer((request, response) => {
  if (request.url !== '/people' || people === null) {
    response.writeHead(people === null ? 503 : 404).end()
    return
  }
  response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(people))
})
server.listen(PEOPLE_PORT, '127.0.0.1')

process.on('SIGTERM', () => {
  stopping = true
  report.open_at_end = open.size
  writeFileSync(outFile('streams.json'), JSON.stringify(report))
  for (const request of open) request.destroy()
  process.exit(0)
})

people = await gather()
console.log(`T-PERF-001: ${report.opened} of ${report.asked} streams are open`)
