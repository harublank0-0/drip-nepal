import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import transmit from '@adonisjs/transmit/services/main'
import {
  conversationChannel,
  conversationFollowable,
  shopInboxChannel,
  type ChatCustomer,
} from '#modules/messaging/queries'
import { call, customer, forgetMade } from '#tests/support/checkout'
import { forgetKeys, type Guest } from '#tests/support/identity'
import { chatSwitchedOn, messagesIn, signedInAs, withStream } from '#tests/support/live'
import { insertConversation, type ConversationRef } from '#tests/support/schema_rows'
import { addMember, createOwnerShop, type OwnerShop } from '#tests/support/shops'

/*
 * Who may follow a conversation's channel, `chat/conversations/{conversationId}` (docs/07 §4.8
 * "The conversation channel"; 01 FR-SHOP-015; chat part C2), and what both chat channels carry,
 * at function level and over HTTP:
 * - T-SHOP-018, `conversationFollowable`: true for the conversation's own customer; false for
 *   another customer, the shop's owner, a manager of the shop, an unknown ID, the ID in upper
 *   case, an ID with a space around it and values PostgreSQL would refuse as a UUID (which run
 *   no query: an answer proves it).
 * - T-SHOP-018 over HTTP, with `chat_enabled` on and every stream opened by a signed-in user: the
 *   customer subscribed to the conversation's channel and the shop's owner subscribed to the
 *   shop's channel both receive `{ type: 'message', conversation_id, message_id }` after the
 *   customer sends and after the shop answers, and `{ type: 'read', conversation_id }` after a
 *   mark that moved, and nothing for the same mark again; the signals hold IDs and no text. A
 *   customer hears nothing of another customer's conversation.
 * - T-SHOP-018 over HTTP, the refusals: another customer, the shop's owner, a manager, the owner
 *   of another shop, an unknown ID, a malformed ID, the ID in upper case, the channel with a
 *   leading or a trailing slash, and the customer on the shop's own channel each get the empty
 *   400, with an open stream for the uid, so the 400 is the refusal and not a missing stream.
 * The rule table and its checks are in tests/unit/platform/live_channel.spec.ts, the signals
 * of each operation in start_and_send.spec.ts, customer_reads.spec.ts and shop_conversations.spec.ts,
 * and the shop's rule in tests/functional/shops/shop_inbox_channel.spec.ts. The rows vanish
 * with the test's transaction; the limiter store commits on its own connection, so each test
 * deletes the keys its customers (`forgetMade`) and its owner made (docs/10 §3.3).
 */

const START = '/api/v1/conversations'
const sendPath = (conversationId: string) => `${START}/${conversationId}/messages`
const readPath = (conversationId: string) => `${START}/${conversationId}/read`
const shopMessagesPath = (slug: string, conversationId: string) =>
  `/api/v1/seller/shops/${slug}/conversations/${conversationId}/messages`

const sendBody = (text: string) => ({ client_message_id: randomUUID(), body: text })

// A customer's first message in a new conversation with `shop`, from the cart: no card.
async function startChat(client: Guest, shop: OwnerShop) {
  const response = await call(client, 'POST', START, {
    shop_slug: shop.slug,
    entry_point: 'cart',
    item: null,
    client_message_id: randomUUID(),
    body: 'Can you deliver to Pokhara by Friday?',
  })
  if (response.status !== 201) {
    throw new Error(`startConversation answered ${response.status}: ${response.text}`)
  }
  return response.body.data.conversation_id as string
}

// The messages on `channel` in the text of a stream, in order.
const heard = (text: string, channel: string) =>
  messagesIn(text).filter((message) => message.channel === channel)

/*
 * A conversation with `shopId` whose ID holds a letter from a to f, so that its upper case is
 * another text: a UUID with none is its own upper case, which would be the lawful channel. The
 * customer is `customerUserId`, or a new one.
 */
async function conversationWithLetter(shopId: string, customerUserId?: string) {
  let conversation = await insertConversation(
    shopId,
    customerUserId ? { customer_user_id: customerUserId } : {}
  )
  while (conversation.id === conversation.id.toUpperCase()) {
    conversation = await insertConversation(shopId, {
      customer_user_id: conversation.customerUserId,
    })
  }
  return conversation
}

// A signed-in user as the customer of `conversationFollowable`.
const asUser = (userId: string): ChatCustomer => ({ kind: 'user', userId })

test.group('T-SHOP-018 who may follow a conversation', () => {
  test('T-SHOP-018 the channel name is chat/conversations/ and the conversation ID', ({
    assert,
  }) => {
    const id = randomUUID()
    assert.equal(conversationChannel(id), `chat/conversations/${id}`)
  })

  test('T-SHOP-018 conversationFollowable is true for the conversation’s own customer only', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    const mine = await conversationWithLetter(shop.shopId)
    const other = await insertConversation(shop.shopId)
    const manager = await addMember(shop.shopId, 'manager')
    const fulfiller = await addMember(shop.shopId, 'order_fulfiller')

    assert.isTrue(await conversationFollowable(asUser(mine.customerUserId), mine.id))
    assert.isTrue(await conversationFollowable(asUser(other.customerUserId), other.id))
    // Another customer of the same shop, and the shop's own members, whose channel is the shop's.
    assert.isFalse(await conversationFollowable(asUser(other.customerUserId), mine.id))
    assert.isFalse(await conversationFollowable(asUser(shop.ownerId), mine.id))
    assert.isFalse(await conversationFollowable(asUser(manager), mine.id))
    assert.isFalse(await conversationFollowable(asUser(fulfiller), mine.id))
    assert.isFalse(await conversationFollowable(asUser(mine.customerUserId), randomUUID()))
  })

  test('T-SHOP-018 an ID in upper case or one PostgreSQL would refuse is not followable, and runs no query', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    const mine = await conversationWithLetter(shop.shopId)
    assert.isTrue(await conversationFollowable(asUser(mine.customerUserId), mine.id))
    assert.notEqual(mine.id.toUpperCase(), mine.id)
    // Any of these would make PostgreSQL refuse the text if it reached the query.
    const values = [
      mine.id.toUpperCase(),
      ` ${mine.id}`,
      `${mine.id} `,
      `${mine.id}x`,
      'not-a-uuid',
      '',
      'a\u0000b',
    ]
    for (const value of values) {
      assert.isFalse(
        await conversationFollowable(asUser(mine.customerUserId), value),
        JSON.stringify(value)
      )
    }
  })
})

type Scene = { shop: OwnerShop; client: Guest; conversation: ConversationRef }

// A shop, a signed-in customer and one conversation of theirs with it.
async function scene(): Promise<Scene> {
  const shop = await createOwnerShop()
  const { user, client } = await customer()
  const conversation = await conversationWithLetter(shop.shopId, user.id)
  return { shop, client, conversation }
}

type Attempt = { client: Guest; channel: string }

const REFUSED: { label: string; attempt: (setup: Scene) => Promise<Attempt> }[] = [
  {
    label: 'another customer',
    attempt: async ({ conversation }) => {
      const { client } = await customer()
      return { client, channel: conversationChannel(conversation.id) }
    },
  },
  {
    label: 'the shop’s owner',
    attempt: async ({ shop, conversation }) => ({
      client: await signedInAs(shop.ownerId),
      channel: conversationChannel(conversation.id),
    }),
  },
  {
    label: 'a manager of the shop',
    attempt: async ({ shop, conversation }) => ({
      client: await signedInAs(await addMember(shop.shopId, 'manager')),
      channel: conversationChannel(conversation.id),
    }),
  },
  {
    label: 'the owner of another shop',
    attempt: async ({ conversation }) => {
      const other = await createOwnerShop()
      return {
        client: await signedInAs(other.ownerId),
        channel: conversationChannel(conversation.id),
      }
    },
  },
  {
    label: 'an unknown ID',
    attempt: async ({ client }) => ({ client, channel: conversationChannel(randomUUID()) }),
  },
  {
    label: 'an ID that is not a UUID',
    attempt: async ({ client }) => ({ client, channel: conversationChannel('not-a-uuid') }),
  },
  {
    label: 'the conversation’s ID in upper case',
    attempt: async ({ client, conversation }) => ({
      client,
      channel: conversationChannel(conversation.id.toUpperCase()),
    }),
  },
  {
    label: 'the channel with a leading slash',
    attempt: async ({ client, conversation }) => ({
      client,
      channel: `/${conversationChannel(conversation.id)}`,
    }),
  },
  {
    label: 'the channel with a trailing slash',
    attempt: async ({ client, conversation }) => ({
      client,
      channel: `${conversationChannel(conversation.id)}/`,
    }),
  },
  {
    label: 'the customer on the shop’s own channel',
    attempt: async ({ client, shop }) => ({ client, channel: shopInboxChannel(shop.shopId) }),
  },
]

test.group('T-SHOP-018 following the chat channels over HTTP', (group) => {
  group.each.setup(chatSwitchedOn)
  group.each.teardown(forgetMade)

  test('T-SHOP-018 the customer on the conversation and the owner on the shop hear each message and each read mark that moved, with IDs and no text', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    const { client } = await customer()
    const owner = await signedInAs(shop.ownerId)
    const conversationId = await startChat(client, shop)
    const conversation = conversationChannel(conversationId)
    const inbox = shopInboxChannel(shop.shopId)
    try {
      await withStream(client, async (customerStream) => {
        await withStream(owner, async (ownerStream) => {
          const followed = await customerStream.subscribe(conversation)
          assert.equal(followed.status, 204, followed.text)
          const watched = await ownerStream.subscribe(inbox)
          assert.equal(watched.status, 204, watched.text)
          assert.include(transmit.getSubscribersFor(conversation), customerStream.uid)
          assert.include(transmit.getSubscribersFor(inbox), ownerStream.uid)

          const asked = await call(
            client,
            'POST',
            sendPath(conversationId),
            sendBody('Is M in stock?')
          )
          assert.equal(asked.status, 201, asked.text)
          const answered = await call(
            owner,
            'POST',
            shopMessagesPath(shop.slug, conversationId),
            sendBody('Yes, M is in stock.')
          )
          assert.equal(answered.status, 201, answered.text)
          // The customer reads the shop's answer: the mark moves.
          const mark = { last_message_id: answered.body.data.id as string }
          const marked = await call(client, 'POST', readPath(conversationId), mark)
          assert.equal(marked.status, 204, marked.text)
          // The same mark again moves nothing, so it sends nothing before the next message.
          const again = await call(client, 'POST', readPath(conversationId), mark)
          assert.equal(again.status, 204, again.text)
          const followUp = await call(
            client,
            'POST',
            sendPath(conversationId),
            sendBody('Please keep one for me.')
          )
          assert.equal(followUp.status, 201, followUp.text)

          const message = (id: string) => ({
            type: 'message',
            conversation_id: conversationId,
            message_id: id,
          })
          const sequence = [
            message(asked.body.data.id),
            message(answered.body.data.id),
            { type: 'read', conversation_id: conversationId },
            message(followUp.body.data.id),
          ]
          const last = followUp.body.data.id as string
          const customerText = await customerStream.readUntil((read) => read.includes(last))
          const ownerText = await ownerStream.readUntil((read) => read.includes(last))

          assert.deepEqual(
            heard(customerText, conversation),
            sequence.map((payload) => ({ channel: conversation, payload }))
          )
          assert.deepEqual(
            heard(ownerText, inbox),
            sequence.map((payload) => ({ channel: inbox, payload }))
          )
          // Each stream heard its own channel and no other, and no text of any message.
          assert.lengthOf(messagesIn(customerText), sequence.length)
          assert.lengthOf(messagesIn(ownerText), sequence.length)
          for (const text of [customerText, ownerText]) {
            assert.notInclude(text, 'in stock')
            assert.notInclude(text, 'keep one')
          }
        })
      })
    } finally {
      await forgetKeys('api_user', shop.ownerId)
    }
  })

  test('T-SHOP-018 a customer hears nothing of another customer’s conversation', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    const ann = await customer()
    const bob = await customer()
    const annsChat = await startChat(ann.client, shop)
    const bobsChat = await startChat(bob.client, shop)
    const channel = conversationChannel(annsChat)
    await withStream(ann.client, async (stream) => {
      const followed = await stream.subscribe(channel)
      assert.equal(followed.status, 204, followed.text)

      const bobSays = await call(bob.client, 'POST', sendPath(bobsChat), sendBody('Bob again'))
      assert.equal(bobSays.status, 201, bobSays.text)
      const annSays = await call(ann.client, 'POST', sendPath(annsChat), sendBody('Ann again'))
      assert.equal(annSays.status, 201, annSays.text)

      const last = annSays.body.data.id as string
      const text = await stream.readUntil((read) => read.includes(last))
      assert.deepEqual(heard(text, channel), [
        {
          channel,
          payload: { type: 'message', conversation_id: annsChat, message_id: last },
        },
      ])
      assert.lengthOf(messagesIn(text), 1)
      assert.notInclude(text, bobsChat)
      assert.notInclude(text, bobSays.body.data.id as string)
    })
  })

  test('T-SHOP-018 {label} gets the same empty 400 with an open stream')
    .with(REFUSED)
    .run(async ({ assert }, { attempt }) => {
      const { client, channel } = await attempt(await scene())
      await withStream(client, async (stream) => {
        const answer = await stream.subscribe(channel)
        assert.equal(answer.status, 400, answer.text)
        assert.equal(answer.text, '')
        assert.notInclude(transmit.getSubscribersFor(channel), stream.uid)
      })
    })
})
