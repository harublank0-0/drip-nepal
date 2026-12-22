// The chat load (T-PERF-001; docs/06 §2.5 and §13.8): messages in 100 live chats, from their
// customers and from the shops' members, while scripts/load/streams.mjs holds the open pages that
// hear them. It gives the people, so their cookies are never in a file.
import { check, sleep } from 'k6'
import exec from 'k6/execution'
import { jsonOf, pick, uuid, Visitor } from './visitor.js'

const TEXTS = [
  'Namaste, is the large still there?',
  'Yes, it is ready to send today.',
  'Please send it to the shop near the gate.',
  'All right, thank you.',
]
const RELOADS = 4

const shopOf = (people, chat) => people.shops.find((shop) => shop.slug === chat.shop)

/*
 * One message: the chats in turn, and in each chat the customer and the shop in turn, so nobody
 * writes more than a few a minute (docs/06 §9.1 `chat_message`). The line it logs goes to a file
 * that scripts/load/check_run.mjs joins with the times the signals arrived; it has no text and no name.
 */
export function chatSend({ people }) {
  const turn = exec.scenario.iterationInTest
  const chat = people.chats[turn % people.chats.length]
  const byShop = (turn + Math.floor(turn / people.chats.length)) % 2 === 1
  const shop = shopOf(people, chat)
  const sender = Visitor.known(byShop ? pick(shop.members) : chat.person)
  const path = byShop ? `/api/v1/seller/shops/${shop.slug}/conversations` : '/api/v1/conversations'
  const sentAt = Date.now()
  const response = sender.send('POST', `${path}/${chat.id}/messages`, 'chat_send', {
    body: { client_message_id: uuid(), body: pick(TEXTS) },
    expect: [201],
  })
  const answer = response.status === 201 ? jsonOf(response) : null
  if (answer) console.log(`sent ${answer.data.id} ${sentAt} ${byShop ? 'shop' : 'customer'}`)
}

// The page object of a server's answer to a first visit (scripts/lighthouse_cart.mjs `pageOf`).
function pageOf(html) {
  const found = /<script data-page="app" type="application\/json">([^<]*)<\/script>/.exec(
    html || ''
  )
  return found ? JSON.parse(found[1]) : null
}

/*
 * A member opens the inbox, and then the page reads itself again, as each signal makes it do: the
 * partial reload of inertia/hooks/use_shop_inbox.ts with the props of shared/ui/inbox.ts.
 */
function inbox(people) {
  const shop = pick(people.shops)
  const member = Visitor.known(pick(shop.members))
  const path = `/seller/${shop.slug}/messages`
  const page = pageOf(member.send('GET', path, 'inbox', { text: true }).body)
  if (!check(page, { 'the inbox is a page': (found) => found !== null })) return
  for (let time = 0; time < RELOADS; time++) {
    sleep(1)
    member.send('GET', path, 'inbox_reload', {
      headers: {
        'X-Inertia': 'true',
        'X-Inertia-Version': page.version,
        'X-Inertia-Partial-Component': page.component,
        'X-Inertia-Partial-Data':
          'chat,current_shop,filter,conversations,next_cursor,conversation,messages',
        'X-Requested-With': 'XMLHttpRequest',
        'X-Poll': '1',
      },
    })
  }
}

// The pages of the chat: half the time a shop's inbox, half the time a guest's own list.
export function chatPages({ people }) {
  if (exec.scenario.iterationInTest % 2 === 0) return inbox(people)
  const guest = pick(people.chats.filter((chat) => chat.guest)).person
  return Visitor.known(guest).send('GET', '/messages', 'messages')
}
