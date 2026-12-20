import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { hmacKeys } from '#config/crypto'
import { DomainError } from '#exceptions/domain_error'
import { forgetChatVisitor } from '#modules/messaging/actions/forget_chat_visitor'
import { requestChatCode } from '#modules/messaging/actions/request_chat_code'
import { sendMessage } from '#modules/messaging/actions/send_message'
import { verifyChatCode } from '#modules/messaging/actions/verify_chat_code'
import { chatCodeHash } from '#modules/messaging/domain/chat_code'
import { takeOverConversation } from '#modules/messaging/internal/customer_scope'
import { chatTokenHash, newChatToken } from '#modules/messaging/queries'
import { clientNetwork } from '#modules/platform/rate_limits'
import { forgetChecksOfShops } from '#tests/support/chat_emails'
import { forgetChatCodes } from '#tests/support/chat_guests'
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
import { forgetKeys, randomIPv4 } from '#tests/support/identity'
import { queued, useJobBoss } from '#tests/support/jobs'
import { captureLogs } from '#tests/support/logs'
import {
  emailCodeValues,
  guestMessageValues,
  insertGuestConversation,
  insertVisitor,
} from '#tests/support/schema_rows'
import { createOwnerShop, type OwnerShop } from '#tests/support/shops'

/*
 * The races of chat's email code and of the take-over by the owner of an address, committed for
 * real on separate connections (docs/10 §3.3; docs/07 §3.8, §4.6; 04a §14.4 "Locks", §14.7; chat
 * part C3). Each test builds what it needs, calls the actions directly so that every call is a
 * request of its own, and deletes what it committed (`cleanup`), also the `chat_code.issued` jobs,
 * which have no worker here and would stay queued for the email tests. A deadlock, a constraint
 * error or any other rejection fails the round, unless the test says it is the answer.
 *
 * - T-SEC-047, six tries at once, the right code at each place in turn: the try is counted by one
 *   conditional `UPDATE` before the code is compared, and the column allows no more than five, so
 *   at most five are compared, whichever holds the right code, and none fails with a constraint
 *   error; the browser's row is locked first, so tries of one browser queue on it.
 * - T-SEC-047, six wrong tries from two tabs: the code is dead after the fifth, and the right code
 *   after them is refused. The same with the browser's row held: five wrong tries queue on it in a
 *   fixed order, the right one comes sixth, and it is refused with the code at five tries.
 * - T-SEC-047, a request, and a try, whose browser's row is deleted while it waits for the row (a
 *   sign-in deletes it): 401, no code row and no job.
 * - T-SEC-047, a stranger's send that waits for the conversation's row while the owner of the
 *   address takes the chat over answers 404 and writes nothing; the owner's send whose browser's row
 *   is deleted while it waits (a sign-in deletes it) answers 401 and writes nothing, and takes
 *   nothing over; that send and a sign-in's delete of the same browser (`forgetChatVisitor`) at
 *   once do not deadlock, which the order "the browser's row before the conversation's"
 *   (04a §14.4) is for.
 * - T-SEC-047, two requests of one browser at once leave one live code and no constraint error, and
 *   two first requests with one cookie that no row holds make one browser row.
 * - T-SEC-047, what a right code locks, held still (chat part C4): the guest conversations under the
 *   address that nobody has proved, in `id` order, so a transaction that holds the first of them and
 *   then asks for the second does not deadlock with it; and none that is proved already, so it does
 *   not wait for one that is held, and leaves the time of its proof.
 */

type Made = {
  shops: OwnerShop[]
  visitors: string[]
  tokenHashes: Buffer[]
  emails: string[]
  networks: string[]
}

const newMade = (): Made => ({ shops: [], visitors: [], tokenHashes: [], emails: [], networks: [] })

// An address of its own, whose limiter keys `cleanup` deletes.
function emailOf(made: Made) {
  const email = `sita-${randomUUID()}@example.com`
  made.emails.push(email)
  return email
}

// A client network of its own for a request, whose limiter key `cleanup` deletes.
function networkOf(made: Made) {
  const ip = randomIPv4()
  made.networks.push(clientNetwork(ip))
  return ip
}

// A browser's row, committed: with a verified email when `email` is given.
async function visitorOf(made: Made, email: string | null = null) {
  const id = email
    ? await insertVisitor({ verified_email: email, verified_at: db.raw('now()') })
    : await insertVisitor()
  made.visitors.push(id)
  return id
}

// Deletes what a test committed, as the migrator, then its shops (`purgeOwnerShop`) and limiter keys.
async function cleanup(made: Made) {
  await forgetChecksOfShops(made.shops.map((shop) => shop.shopId))
  const trx = await db.connection(MIGRATOR_CONNECTION).transaction()
  try {
    const named = made.tokenHashes.length
      ? await trx.from('chat_visitors').whereIn('token_hash', made.tokenHashes).select('id')
      : []
    const visitorIds = [...made.visitors, ...named.map((row) => row.id as string)]
    const codes = visitorIds.length
      ? await trx.from('chat_email_codes').whereIn('visitor_id', visitorIds).select('id')
      : []
    const shopIds = made.shops.map((shop) => shop.shopId)
    if (shopIds.length > 0) await trx.from('conversations').whereIn('shop_id', shopIds).delete()
    if (codes.length > 0) {
      await trx.rawQuery(
        `DELETE FROM pgboss.job WHERE name = 'notifications.dispatch'
           AND data->>'chat_email_code_id' = ANY(?::text[])`,
        [codes.map((row) => row.id as string)]
      )
    }
    if (visitorIds.length > 0) await trx.from('chat_visitors').whereIn('id', visitorIds).delete()
    await trx.commit()
  } catch (error) {
    await trx.rollback()
    throw error
  }
  for (const shop of made.shops) await purgeOwnerShop(shop)
  await forgetChatCodes(...made.emails)
  for (const network of made.networks) await forgetKeys('chat_code_ip', network)
}

// A code made straight in the table, with a known hash.
async function codeFor(visitorId: string, email: string, code: string) {
  const [row] = await db
    .table('chat_email_codes')
    .insert(
      emailCodeValues(visitorId, {
        email,
        code_hash: chatCodeHash(hmacKeys.chatCode.release(), code),
      })
    )
    .returning('id')
  return row.id as string
}

const wrongOf = (code: string, offset = 1) =>
  String((Number(code) + offset) % 1_000_000).padStart(6, '0')

const attemptsOf = (codeId: string) =>
  db
    .from('chat_email_codes')
    .where('id', codeId)
    .first()
    .then((row) => row.attempts as number)

test.group('T-SEC-047 the tries of one code at once', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })

  test('T-SEC-047 six tries at once count as five at most, whichever holds the right code, and none fails with a constraint error', async ({
    assert,
  }) => {
    for (let place = 0; place < 6; place++) {
      const made = newMade()
      try {
        const email = emailOf(made)
        const visitorId = await visitorOf(made)
        const code = '042817'
        const codeId = await codeFor(visitorId, email, code)
        // Six tries at once; the right code is the one at `place`, and the five others are all different.
        const tries = Array.from({ length: 6 }, (_, index) =>
          index === place ? code : wrongOf(code, index + 1)
        )
        const results = await Promise.allSettled(
          tries.map((attempt) => verifyChatCode({ visitorId, email, code: attempt }))
        )

        // Every call ended in the 422, or in the one success: never in a constraint error or a deadlock.
        for (const result of results) {
          if (result.status === 'rejected') {
            assert.instanceOf(
              result.reason,
              DomainError,
              `place ${place}: ${describe(result.reason)}`
            )
            assert.equal((result.reason as DomainError).problemCode, 'VALIDATION_FAILED')
          }
        }
        const verified = results.filter((result) => result.status === 'fulfilled')
        assert.isAtMost(verified.length, 1, `place ${place}`)
        const counted = await attemptsOf(codeId)

        const row = await db.from('chat_email_codes').where('id', codeId).first()
        const browser = await db.from('chat_visitors').where('id', visitorId).first()
        if (verified.length === 1) {
          // The right code was among the first five, and ended the code: none after it was counted.
          assert.isTrue(counted >= 1 && counted <= 5, `place ${place}: ${counted} tries counted`)
          assert.isNotNull(row.consumed_at)
          assert.equal(browser.verified_email, email)
        } else {
          // The right code came sixth: it was never compared, and the code is dead.
          assert.equal(counted, 5, `place ${place}: five were counted, no sixth`)
          assert.isNull(row.consumed_at)
          assert.isNull(browser.verified_email)
        }
      } finally {
        await cleanup(made)
      }
    }
  })

  test('T-SEC-047 six wrong tries from two tabs end the code at the fifth, and the right code after them is refused', async ({
    assert,
  }) => {
    for (let round = 1; round <= 4; round++) {
      const made = newMade()
      try {
        const email = emailOf(made)
        const visitorId = await visitorOf(made)
        const code = '710293'
        const codeId = await codeFor(visitorId, email, code)
        const tab = (offset: number) =>
          Promise.allSettled(
            [0, 1, 2].map((index) =>
              verifyChatCode({ visitorId, email, code: wrongOf(code, offset + index) })
            )
          )
        const [first, second] = await Promise.all([tab(1), tab(4)])
        for (const result of [...first, ...second]) {
          assert.equal(result.status, 'rejected')
          const reason = (result as PromiseRejectedResult).reason
          assert.instanceOf(reason, DomainError, `round ${round}: ${describe(reason)}`)
        }
        assert.equal(await attemptsOf(codeId), 5, `round ${round}`)

        const right = await settled(verifyChatCode({ visitorId, email, code }))
        assert.equal(problemOf(right), 'VALIDATION_FAILED', `round ${round}: the code is dead`)
        assert.equal(await attemptsOf(codeId), 5)
        const browser = await db.from('chat_visitors').where('id', visitorId).first()
        assert.isNull(browser.verified_email)
      } finally {
        await cleanup(made)
      }
    }
  })

  test('T-SEC-047 five wrong tries queued on the held row of the browser and then the right one: the right one is refused with the code at five tries', async ({
    assert,
  }) => {
    const made = newMade()
    try {
      const email = emailOf(made)
      const visitorId = await visitorOf(made)
      const code = '315264'
      const codeId = await codeFor(visitorId, email, code)

      const tries: Promise<Outcome<void>>[] = []
      const holder = await db.transaction()
      try {
        // The holder has the browser's row, as a request or a try of the same browser would.
        await holder.rawQuery('SELECT id FROM chat_visitors WHERE id = ? FOR NO KEY UPDATE', [
          visitorId,
        ])
        for (let sent = 1; sent <= 6; sent++) {
          const attempt = sent <= 5 ? wrongOf(code, sent) : code
          tries.push(settled(verifyChatCode({ visitorId, email, code: attempt })))
          // Each try waits on the row before the next is sent, so they are served in this order.
          await waitForLockWaiter('chat_visitors', sent)
        }
        await holder.commit()
      } catch (error) {
        if (!holder.isCompleted) await holder.rollback()
        await Promise.allSettled(tries)
        throw error
      }
      const outcomes = await Promise.all(tries)

      assert.deepEqual(
        outcomes.map(problemOf),
        Array.from({ length: 6 }, () => 'VALIDATION_FAILED'),
        'all six are refused, the right one last'
      )
      assert.equal(await attemptsOf(codeId), 5)
      const row = await db.from('chat_email_codes').where('id', codeId).first()
      assert.isNull(row.consumed_at)
      const browser = await db.from('chat_visitors').where('id', visitorId).first()
      assert.isNull(browser.verified_email)
    } finally {
      await cleanup(made)
    }
  })

  test('T-SEC-047 a try whose browser’s row is deleted while it waits for the row answers 401 and leaves no code row and no job', async ({
    assert,
  }) => {
    const made = newMade()
    try {
      const email = emailOf(made)
      const visitorId = await visitorOf(made)
      const codeId = await codeFor(visitorId, email, '482910')
      const before = await queued('notifications.dispatch')

      const trx = await db.transaction()
      const outcome = await commitWhileWaiting(trx, {
        // A sign-in deletes the browser's row, and with it the code.
        write: (writer) => writer.from('chat_visitors').where('id', visitorId).delete(),
        request: () => settled(verifyChatCode({ visitorId, email, code: '482910' })),
        relation: 'chat_visitors',
      })

      assert.equal(problemOf(outcome), 'UNAUTHENTICATED')
      assert.isNull(await db.from('chat_email_codes').where('id', codeId).first())
      assert.isNull(await db.from('chat_visitors').where('id', visitorId).first())
      assert.lengthOf(await queued('notifications.dispatch'), before.length, 'no job was sent')
    } finally {
      await cleanup(made)
    }
  })
})

test.group('T-SEC-047 the owner of an address takes a chat over', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })

  // A shop, a stranger's chat under Sita's address, and Sita's browser, which has proved it.
  async function round() {
    const made = newMade()
    const shop = await createOwnerShop()
    made.shops.push(shop)
    const email = emailOf(made)
    const stranger = await visitorOf(made)
    const sita = await visitorOf(made, email)
    const chat = await insertGuestConversation(shop.shopId, {
      started_visitor_id: stranger,
      guest_email: email,
    })
    await db.table('conversation_messages').insert(guestMessageValues(chat))
    const messages = () => db.from('conversation_messages').where('conversation_id', chat.id)
    const holder = () =>
      db
        .from('conversations')
        .where('id', chat.id)
        .first()
        .then((row) => row.started_visitor_id as string | null)
    return { made, shop, email, stranger, sita, chat, messages, holder }
  }

  test('T-SEC-047 a stranger’s send that waits for the row while the owner takes the chat over answers 404 and writes nothing', async ({
    assert,
  }) => {
    const { made, email, stranger, sita, chat, messages, holder } = await round()
    try {
      const before = await messages()
      const trx = await db.transaction()
      const outcome = await commitWhileWaiting(trx, {
        // The owner's transaction holds the row and has made the chat its own.
        write: (writer) =>
          takeOverConversation(writer, chat.id, {
            kind: 'guest',
            visitorId: sita,
            verifiedEmail: email,
            openedIds: [],
          }),
        request: () =>
          settled(
            sendMessage({
              customer: { kind: 'guest', visitorId: stranger, verifiedEmail: null, openedIds: [] },
              conversationId: chat.id,
              clientMessageId: randomUUID(),
              body: 'Still mine',
            })
          ),
        relation: 'conversations',
      })

      assert.equal(problemOf(outcome), 'NOT_FOUND', 'the stranger’s send was refused')
      assert.lengthOf(await messages(), before.length, 'nothing was written')
      assert.equal(await holder(), sita, 'the owner holds the chat')
    } finally {
      await cleanup(made)
    }
  })

  test('T-SEC-047 the owner’s send whose browser’s row is deleted while it waits answers 401, writes nothing and takes nothing over', async ({
    assert,
  }) => {
    const { made, email, stranger, sita, chat, messages, holder } = await round()
    try {
      const before = await messages()
      const trx = await db.transaction()
      const outcome = await commitWhileWaiting(trx, {
        // A sign-in deletes the browser's row; the send waits for it, holding nothing else yet.
        write: (writer) => writer.from('chat_visitors').where('id', sita).delete(),
        request: () =>
          settled(
            sendMessage({
              customer: { kind: 'guest', visitorId: sita, verifiedEmail: email, openedIds: [] },
              conversationId: chat.id,
              clientMessageId: randomUUID(),
              body: 'Yes, it is Sita',
            })
          ),
        relation: 'chat_visitors',
      })

      assert.equal(problemOf(outcome), 'UNAUTHENTICATED', 'the send was refused')
      assert.lengthOf(await messages(), before.length, 'nothing was written')
      assert.equal(await holder(), stranger, 'nothing was taken over')
    } finally {
      await cleanup(made)
    }
  })

  test('T-SEC-047 the owner’s send and a sign-in that deletes the same browser’s row, at once, do not deadlock', async ({
    assert,
  }) => {
    for (let attempt = 1; attempt <= 8; attempt++) {
      const { made, email, stranger, sita, chat, shop, messages, holder } = await round()
      try {
        // A chat the browser started itself, which the delete's `SET NULL` has to touch.
        await insertGuestConversation(shop.shopId, { started_visitor_id: sita, guest_email: email })
        const sitaRow = await db.from('chat_visitors').where('id', sita).firstOrFail()
        const sitaHash = sitaRow.token_hash as Buffer
        let results: [Outcome<unknown>, Outcome<unknown>] | undefined
        const lines = await captureLogs(async () => {
          results = await Promise.all([
            settled(
              sendMessage({
                customer: { kind: 'guest', visitorId: sita, verifiedEmail: email, openedIds: [] },
                conversationId: chat.id,
                clientMessageId: randomUUID(),
                body: 'Yes, it is Sita',
              })
            ),
            // The delete of a sign-in: the browser's row, its conversations in `id` order, then the delete.
            settled(forgetChatVisitor(sitaHash)),
          ])
        })
        const [send, signIn] = results!
        assert.isFalse('error' in signIn, `attempt ${attempt}: the delete answered`)
        // The send either won the race (and its message is there) or found the row gone: 401.
        if ('error' in send) {
          assert.equal(
            problemOf(send),
            'UNAUTHENTICATED',
            `attempt ${attempt}: ${describe(send.error)}`
          )
          assert.equal(await holder(), stranger)
        } else {
          assert.lengthOf(await messages(), 2, `attempt ${attempt}: the message was written`)
        }
        assert.lengthOf(deadlocks(lines), 0, `attempt ${attempt}: no deadlock was retried`)
      } finally {
        await cleanup(made)
      }
    }
  })
})

test.group('T-SEC-047 requests for a code at once', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })

  test('T-SEC-047 two requests of one browser at once leave one live code and fail with no constraint error', async ({
    assert,
  }) => {
    for (let round = 1; round <= 5; round++) {
      const made = newMade()
      try {
        const email = emailOf(made)
        const visitorId = await visitorOf(made)
        const request = () =>
          requestChatCode({
            browser: { kind: 'guest', visitorId },
            email,
            ip: networkOf(made),
            requestId: null,
          })
        const results = await Promise.allSettled([request(), request()])
        for (const result of results) {
          if (result.status === 'rejected')
            assert.fail(`round ${round}: ${describe(result.reason)}`)
        }
        const codes = await db.from('chat_email_codes').where('visitor_id', visitorId)
        assert.lengthOf(codes, 2, `round ${round}: both made a code`)
        assert.lengthOf(
          codes.filter((code) => code.consumed_at === null),
          1,
          `round ${round}: one is live`
        )
      } finally {
        await cleanup(made)
      }
    }
  })

  test('T-SEC-047 a request whose browser’s row is deleted while it waits for the row answers 401 and leaves no code row and no job', async ({
    assert,
  }) => {
    const made = newMade()
    try {
      const email = emailOf(made)
      const visitorId = await visitorOf(made)
      const before = await queued('notifications.dispatch')

      const trx = await db.transaction()
      const outcome = await commitWhileWaiting(trx, {
        // A sign-in deletes the browser's row while the request waits to lock it.
        write: (writer) => writer.from('chat_visitors').where('id', visitorId).delete(),
        request: () =>
          settled(
            requestChatCode({
              browser: { kind: 'guest', visitorId },
              email,
              ip: networkOf(made),
              requestId: null,
            })
          ),
        relation: 'chat_visitors',
      })

      assert.equal(problemOf(outcome), 'UNAUTHENTICATED')
      assert.lengthOf(await db.from('chat_email_codes').where('visitor_id', visitorId), 0)
      assert.isNull(await db.from('chat_visitors').where('id', visitorId).first())
      assert.lengthOf(await queued('notifications.dispatch'), before.length, 'no job was sent')
    } finally {
      await cleanup(made)
    }
  })

  test('T-SEC-047 two first requests at once with one cookie that no row holds make one browser row and one live code', async ({
    assert,
  }) => {
    for (let round = 1; round <= 5; round++) {
      const made = newMade()
      try {
        const email = emailOf(made)
        const tokenHash = chatTokenHash(newChatToken()) as Buffer
        made.tokenHashes.push(tokenHash)
        const request = () =>
          requestChatCode({
            browser: { kind: 'new_guest', tokenHash },
            email,
            ip: networkOf(made),
            requestId: null,
          })
        const results = await Promise.allSettled([request(), request()])
        for (const result of results) {
          if (result.status === 'rejected')
            assert.fail(`round ${round}: ${describe(result.reason)}`)
        }
        const visitors = await db.from('chat_visitors').where('token_hash', tokenHash)
        assert.lengthOf(visitors, 1, `round ${round}: one browser row`)
        const codes = await db.from('chat_email_codes').where('visitor_id', visitors[0].id)
        assert.lengthOf(codes, 2, `round ${round}: both made a code`)
        assert.lengthOf(
          codes.filter((code) => code.consumed_at === null),
          1,
          `round ${round}: one is live`
        )
      } finally {
        await cleanup(made)
      }
    }
  })
})

test.group('T-SEC-047 what a right code locks, held still', () => {
  // IDs in ascending order, which is the order of a lock on them.
  const ascendingIds = (count: number) =>
    Array.from({ length: count }, () => randomUUID()).sort((first, second) =>
      first < second ? -1 : 1
    )

  /*
   * Guest conversations of `shopId` under `email` with the given IDs and times of proof, none of them
   * started by a browser. They are made from the largest ID to the smallest, and the newest message
   * is on the largest, so that the order an index gives (newest first) is the reverse of the order
   * in which a right code must lock them.
   */
  async function chatsUnder(shopId: string, email: string, ids: string[], proved: (Date | null)[]) {
    for (let rank = ids.length - 1; rank >= 0; rank--) {
      const time = new Date(Date.UTC(2026, 10, 1, 10, rank))
      await insertGuestConversation(shopId, {
        id: ids[rank],
        started_visitor_id: null,
        guest_email: email,
        guest_email_proved_at: proved[rank],
        last_message_at: time,
        last_customer_message_at: time,
      })
    }
  }

  const holderOf = async (conversationId: string) => {
    const trx = await db.transaction()
    await trx.rawQuery('SELECT id FROM conversations WHERE id = ? FOR UPDATE', [conversationId])
    return trx
  }

  async function release(trx: TransactionClientContract) {
    if (!trx.isCompleted) await trx.rollback()
  }

  const provedAtOf = (conversationId: string) =>
    db
      .from('conversations')
      .where('id', conversationId)
      .firstOrFail()
      .then((row) => row.guest_email_proved_at as Date | null)

  test('T-SEC-047 a right code locks the unproved guest conversations under the address in id order: a transaction that holds the first and then asks for the second does not wait for it', async ({
    assert,
  }) => {
    const made = newMade()
    try {
      const shop = await createOwnerShop()
      made.shops.push(shop)
      const email = emailOf(made)
      const sita = await visitorOf(made)
      await codeFor(sita, email, '135790')
      const [low, high] = ascendingIds(2)
      await chatsUnder(shop.shopId, email, [low, high], [null, null])

      let outcome: Outcome<void> | undefined
      const lines = await captureLogs(async () => {
        // Another transaction that locks conversations in id order, half way: it holds the first.
        const holder = await holderOf(low)
        const verifying = settled(verifyChatCode({ visitorId: sita, email, code: '135790' }))
        try {
          await waitForLockWaiter('conversations')
          // The right code has the browser's row and asked for the first conversation only.
          await holder.rawQuery('SELECT id FROM conversations WHERE id = ? FOR UPDATE', [high])
          await holder.commit()
        } catch (error) {
          await release(holder)
          await verifying
          throw error
        }
        // Inside the capture: a wrong order has been cancelled and retried before it ends.
        outcome = await verifying
      })

      const answered = outcome as Outcome<void>
      assert.isTrue('value' in answered, 'error' in answered ? describe(answered.error) : '')
      assert.lengthOf(deadlocks(lines), 0, 'no deadlock was retried')
      assert.isNotNull(await provedAtOf(low))
      assert.isNotNull(await provedAtOf(high))
      const browser = await db.from('chat_visitors').where('id', sita).firstOrFail()
      assert.equal(browser.verified_email, email)
    } finally {
      await cleanup(made)
    }
  })

  test('T-SEC-047 a right code does not wait for a conversation that is proved already, and proves the others, leaving the time of the first', async ({
    assert,
  }) => {
    const made = newMade()
    try {
      const shop = await createOwnerShop()
      made.shops.push(shop)
      const email = emailOf(made)
      const sita = await visitorOf(made)
      await codeFor(sita, email, '135790')
      const [proved, open] = ascendingIds(2)
      const earlier = new Date('2026-12-01T10:00:00.000Z')
      await chatsUnder(shop.shopId, email, [proved, open], [earlier, null])

      // Another transaction holds the proved conversation for the whole of the right code's try.
      const holder = await holderOf(proved)
      let outcome: Outcome<void>
      try {
        outcome = await settled(verifyChatCode({ visitorId: sita, email, code: '135790' }))
      } finally {
        await release(holder)
      }

      assert.isTrue('value' in outcome, 'error' in outcome ? describe(outcome.error) : '')
      assert.isNotNull(await provedAtOf(open))
      const kept = await provedAtOf(proved)
      assert.equal(kept?.getTime(), earlier.getTime())
    } finally {
      await cleanup(made)
    }
  })
})
