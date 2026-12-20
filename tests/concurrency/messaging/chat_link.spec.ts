import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { hmacKeys } from '#config/crypto'
import { UserFactory } from '#database/factories/user_factory'
import { adoptGuestConversations } from '#modules/messaging/actions/adopt_guest_conversations'
import { forgetChatVisitor } from '#modules/messaging/actions/forget_chat_visitor'
import { openChatLink, type ChatLinkCaller } from '#modules/messaging/actions/open_chat_link'
import { sendMessage } from '#modules/messaging/actions/send_message'
import { chatTokenHash, newChatToken, signChatLink } from '#modules/messaging/queries'
import { forgetChecksOfShops } from '#tests/support/chat_emails'
import {
  chatVisitor,
  forgetChatGuests,
  guestChat,
  type ChatVisitor,
} from '#tests/support/chat_guests'
import {
  commitWhileWaiting,
  deadlocks,
  describe,
  problemOf,
  purgeOwnerShop,
  settled,
  waitForLockWaiter,
  type Outcome,
} from '#tests/support/concurrency'
import { MIGRATOR_CONNECTION } from '#tests/support/database'
import { useJobBoss } from '#tests/support/jobs'
import { captureLogs, type LogLine } from '#tests/support/logs'
import { createOwnerShop, type OwnerShop } from '#tests/support/shops'

/*
 * The races of the press on an emailed link (`openChatLink`), committed for real on separate
 * connections (docs/10 §3.3; docs/07 §4.6 "A link in an email opens one chat"; 04a §14.4 "Locks",
 * §14.8; chat part C4). Every call is the action itself, a request of its own, and every test
 * deletes what it committed (`removeRound`). A deadlock is found two ways: a call that rejects, and
 * a line `db.deadlock_retry` of `withTx`, which retries a deadlock once and would otherwise hide it.
 *
 * - T-SEC-048, a press that waits for the conversation's row while the chat moves into an account:
 *   404, no opening, no proof of the address, and no row for a browser that had none. A press that
 *   read the conversation before the lock would open an account's chat.
 * - T-SEC-048, a press against a sign-in on the same browser, which deletes the browser's row
 *   (`forgetChatVisitor`): the row gone first gives 401; in any order no opening is left and nothing
 *   deadlocks, held still in the one order that would show a conversation locked before the
 *   browser's row, and in several rounds at once.
 * - T-SEC-048, two presses at once: one row, with the later of the two ends, and one browser's row
 *   when no row held the token yet.
 * - T-SEC-048, the owner's signed-in press while their sign-in elsewhere moves the same chats: it
 *   waits, and then opens the chat that has moved.
 * - T-SEC-048, a send through a link whose browser's row is deleted while it waits for that row:
 *   401 and nothing written or taken over.
 */

const ROUNDS = 6
const DAY_MS = 24 * 60 * 60 * 1000
const inDays = (days: number) => new Date(Date.now() + days * DAY_MS)
const wholeSeconds = (time: Date) => Math.floor(time.getTime() / 1000) * 1000

type Round = {
  shop: OwnerShop
  // The browser that started the chat, and a second one, which presses the link.
  starter: ChatVisitor
  reader: ChatVisitor
  chat: { id: string; guestEmail: string }
  userIds: string[]
  hashes: Buffer[]
}

// A new active shop with a guest's chat, and two browsers, all committed.
async function newRound(values: Record<string, unknown> = {}): Promise<Round> {
  const shop = await createOwnerShop()
  const starter = await chatVisitor()
  const reader = await chatVisitor()
  const chat = await guestChat(shop.shopId, { started_visitor_id: starter.id, ...values })
  return { shop, starter, reader, chat, userIds: [], hashes: [] }
}

async function newAccount(round: Round, email?: string) {
  const user = await UserFactory.merge(email ? { email } : {}).create()
  round.userIds.push(user.id)
  return user
}

// Deletes what a round committed, as the migrator, then the shop (`purgeOwnerShop`).
async function removeRound(round: Round) {
  await forgetChecksOfShops([round.shop.shopId])
  const trx = await db.connection(MIGRATOR_CONNECTION).transaction()
  try {
    await trx.from('conversations').where('shop_id', round.shop.shopId).delete()
    await trx.from('chat_visitors').whereIn('id', [round.starter.id, round.reader.id]).delete()
    if (round.hashes.length > 0) {
      await trx.from('chat_visitors').whereIn('token_hash', round.hashes).delete()
    }
    if (round.userIds.length > 0) {
      await trx.from('sessions').whereIn('user_id', round.userIds).delete()
      await trx.from('users').whereIn('id', round.userIds).delete()
    }
    await trx.commit()
  } catch (error) {
    await trx.rollback()
    throw error
  }
  await purgeOwnerShop(round.shop)
  await forgetChatGuests()
}

// The press on the link of the round's chat, as the controller calls it.
const press = (round: Round, caller: ChatLinkCaller, expiresAt: Date = inDays(6)) =>
  settled(
    openChatLink({
      token: signChatLink(hmacKeys.chatLink.release(), round.chat.id, expiresAt),
      caller,
    })
  )

const asKnown = (browser: ChatVisitor): ChatLinkCaller => ({
  kind: 'guest',
  visitorId: browser.id,
})

// A browser whose cookie no row holds yet.
function newBrowser(round: Round): { tokenHash: Buffer; caller: ChatLinkCaller } {
  const tokenHash = chatTokenHash(newChatToken()) as Buffer
  round.hashes.push(tokenHash)
  return { tokenHash, caller: { kind: 'new_guest', tokenHash } }
}

const chatRow = (round: Round) => db.from('conversations').where('id', round.chat.id).firstOrFail()

const openingsOf = (round: Round) =>
  db.from('chat_visitor_openings').where('conversation_id', round.chat.id)

const messagesOf = async (round: Round) => {
  const rows = await db.from('conversation_messages').where('conversation_id', round.chat.id)
  return rows.length
}

// As a sign-in gives a guest's chat to an account: the account in, every guest column and the browser out.
const giveToAccount = (round: Round, userId: string) => async (trx: TransactionClientContract) => {
  await trx.from('conversations').where('id', round.chat.id).update({
    customer_user_id: userId,
    guest_name: null,
    guest_email: null,
    started_visitor_id: null,
    guest_age_confirmed_at: null,
    guest_notice_version: null,
  })
}

// A rejection as a failure message: its class and code, never its text.
const failureOf = (outcome: Outcome<unknown>) =>
  'error' in outcome ? describe(outcome.error) : null

test.group('T-SEC-048 a press while the chat changes hands', () => {
  test('T-SEC-048 a press that waits while the chat moves into an account answers 404 and writes nothing, for a known browser and for one without a row', async ({
    assert,
  }) => {
    for (const kind of ['known', 'new'] as const) {
      const round = await newRound()
      try {
        const account = await newAccount(round)
        const fresh = newBrowser(round)
        const trx = await db.transaction()
        const outcome = await commitWhileWaiting(trx, {
          write: giveToAccount(round, account.id),
          request: () => press(round, kind === 'known' ? asKnown(round.reader) : fresh.caller),
          relation: 'conversations',
        })

        assert.equal(problemOf(outcome), 'NOT_FOUND', kind)
        assert.lengthOf(await openingsOf(round), 0, kind)
        const row = await chatRow(round)
        assert.equal(row.customer_user_id, account.id)
        assert.isNull(row.guest_email_proved_at, 'nothing was proved')
        assert.isNull(
          await db.from('chat_visitors').where('token_hash', fresh.tokenHash).first(),
          'the new browser’s row was rolled back'
        )
      } finally {
        await removeRound(round)
      }
    }
  })

  test('T-SEC-048 the owner’s signed-in press that waits while their sign-in elsewhere moves the chats opens the chat, which moved once', async ({
    assert,
  }) => {
    const email = `conc-link-${randomUUID()}@example.com`
    const round = await newRound({ guest_email: email })
    try {
      const owner = await newAccount(round, email)
      const trx = await db.transaction()
      const outcome = await commitWhileWaiting(trx, {
        write: giveToAccount(round, owner.id),
        request: () => press(round, { kind: 'user', userId: owner.id }),
        relation: 'conversations',
      })
      assert.isNull(failureOf(outcome))
      assert.deepEqual(outcome, { value: { conversationId: round.chat.id } })
      const row = await chatRow(round)
      assert.equal(row.customer_user_id, owner.id)
      assert.lengthOf(await openingsOf(round), 0)
      assert.deepEqual(await adoptGuestConversations(owner.id), { moved: 0 })
    } finally {
      await removeRound(round)
    }
  })
})

test.group('T-SEC-048 a press against a sign-in on the same browser', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })

  test('T-SEC-048 a press whose browser’s row is deleted while it waits for the row answers 401 and leaves no opening', async ({
    assert,
  }) => {
    const round = await newRound()
    try {
      const trx = await db.transaction()
      const outcome = await commitWhileWaiting(trx, {
        write: (writer) => writer.from('chat_visitors').where('id', round.reader.id).delete(),
        request: () => press(round, asKnown(round.reader)),
        relation: 'chat_visitors',
      })
      assert.equal(problemOf(outcome), 'UNAUTHENTICATED')
      assert.lengthOf(await openingsOf(round), 0)
      const row = await chatRow(round)
      assert.isNull(row.guest_email_proved_at)
    } finally {
      await removeRound(round)
    }
  })

  test('T-SEC-048 the press takes the browser’s row before the conversation: a sign-in’s delete that comes meanwhile waits for it, and neither waits for the other', async ({
    assert,
  }) => {
    const round = await newRound()
    try {
      let pressed: Outcome<unknown> | undefined
      let forgotten: Outcome<boolean> | undefined
      const lines = await captureLogs(async () => {
        // Another transaction holds the conversation. The browser started it, so the delete of the
        // browser's row asks for the same two rows as the press.
        const holder = await db.transaction()
        const pending: Promise<unknown>[] = []
        try {
          await holder.rawQuery('SELECT id FROM conversations WHERE id = ? FOR UPDATE', [
            round.chat.id,
          ])
          const pressing = press(round, asKnown(round.starter))
          pending.push(pressing)
          await waitForLockWaiter('conversations')
          const forgetting = settled(forgetChatVisitor(round.starter.hash))
          pending.push(forgetting)
          // The press holds the browser's row already: a press that asked for the conversation first
          // would leave the row free, and nobody would ever wait for it here.
          await waitForLockWaiter('chat_visitors')
          await holder.commit()
          pressed = await pressing
          forgotten = await forgetting
        } catch (error) {
          if (!holder.isCompleted) await holder.rollback()
          await Promise.allSettled(pending)
          throw error
        }
      })
      assert.deepEqual(pressed, { value: { conversationId: round.chat.id } })
      assert.deepEqual(forgotten, { value: true })
      assert.lengthOf(deadlocks(lines), 0, 'no deadlock was retried')
      assert.lengthOf(await openingsOf(round), 0, 'the opening went with the browser’s row')
    } finally {
      await removeRound(round)
    }
  })

  test('T-SEC-048 a press and a sign-in’s delete of the same browser at once leave no opening and deadlock nowhere', async ({
    assert,
  }) => {
    for (let time = 1; time <= ROUNDS; time++) {
      const round = await newRound()
      try {
        // In turn the browser that started the chat and one that did not.
        const browser = time % 2 === 0 ? round.starter : round.reader
        let outcomes: [Outcome<unknown>, Outcome<boolean>] | undefined
        const lines: readonly LogLine[] = await captureLogs(async () => {
          outcomes = await Promise.all([
            press(round, asKnown(browser)),
            settled(forgetChatVisitor(browser.hash)),
          ])
        })
        const [pressed, forgotten] = outcomes!
        assert.deepEqual(forgotten, { value: true }, `round ${time}`)
        // The press came first and its opening went with the row, or it found no row.
        if ('error' in pressed) {
          assert.equal(problemOf(pressed), 'UNAUTHENTICATED', `round ${time}`)
        }
        assert.lengthOf(deadlocks(lines), 0, `round ${time}: no deadlock was retried`)
        assert.lengthOf(await openingsOf(round), 0, `round ${time}`)
        assert.isNull(await db.from('chat_visitors').where('id', browser.id).first())
      } finally {
        await removeRound(round)
      }
    }
  }).timeout(60_000)

  test('T-SEC-048 a send through a link whose browser’s row is deleted while it waits for the row answers 401, writes nothing and takes nothing over', async ({
    assert,
  }) => {
    const round = await newRound()
    try {
      assert.isNull(failureOf(await press(round, asKnown(round.reader))))
      const before = await messagesOf(round)
      const trx = await db.transaction()
      const outcome = await commitWhileWaiting(trx, {
        write: (writer) => writer.from('chat_visitors').where('id', round.reader.id).delete(),
        request: () =>
          settled(
            sendMessage({
              customer: {
                kind: 'guest',
                visitorId: round.reader.id,
                verifiedEmail: null,
                openedIds: [round.chat.id],
              },
              conversationId: round.chat.id,
              clientMessageId: randomUUID(),
              body: 'Too late',
            })
          ),
        relation: 'chat_visitors',
      })
      assert.equal(problemOf(outcome), 'UNAUTHENTICATED')
      assert.equal(await messagesOf(round), before)
      const row = await chatRow(round)
      assert.equal(row.started_visitor_id, round.starter.id)
    } finally {
      await removeRound(round)
    }
  })
})

test.group('T-SEC-048 two presses at once', () => {
  test('T-SEC-048 an older and a newer link pressed at once in one browser leave one row, with the later end', async ({
    assert,
  }) => {
    for (let time = 1; time <= ROUNDS; time++) {
      const round = await newRound()
      try {
        const newer = inDays(6)
        const ends = time % 2 === 0 ? [newer, inDays(2)] : [inDays(2), newer]
        const outcomes = await Promise.all(
          ends.map((expiresAt) => press(round, asKnown(round.reader), expiresAt))
        )
        assert.deepEqual(outcomes.map(failureOf), [null, null], `round ${time}`)
        const openings = await openingsOf(round)
        assert.lengthOf(openings, 1, `round ${time}`)
        assert.equal(openings[0].visitor_id, round.reader.id)
        assert.equal((openings[0].expires_at as Date).getTime(), wholeSeconds(newer))
      } finally {
        await removeRound(round)
      }
    }
  }).timeout(60_000)

  test('T-SEC-048 two first presses at once with one cookie that no row holds make one browser’s row and one opening', async ({
    assert,
  }) => {
    for (let time = 1; time <= ROUNDS; time++) {
      const round = await newRound()
      try {
        const { tokenHash, caller } = newBrowser(round)
        const outcomes = await Promise.all([press(round, caller), press(round, caller)])
        assert.deepEqual(outcomes.map(failureOf), [null, null], `round ${time}`)
        const visitors = await db.from('chat_visitors').where('token_hash', tokenHash)
        assert.lengthOf(visitors, 1, `round ${time}`)
        const openings = await openingsOf(round)
        assert.deepEqual(
          openings.map((opening) => opening.visitor_id),
          [visitors[0].id],
          `round ${time}`
        )
      } finally {
        await removeRound(round)
      }
    }
  }).timeout(60_000)
})
