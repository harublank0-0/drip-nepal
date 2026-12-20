import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import {
  callWith,
  chatCookieNow,
  chatCookies,
  chatVisitor,
  forgetChatGuests,
  verifiedVisitor,
  type ChatVisitor,
} from '#tests/support/chat_guests'
import { forgetMade, visitor } from '#tests/support/checkout'
import { MIGRATOR_CONNECTION } from '#tests/support/database'

/*
 * A close whose delete fails (`closeGuestChats`; docs/06 §13.8 "Closing chats on a device", §5.3;
 * 07 §3.2 "Cleared by the guest"; 04a §14.4 "Locks"; chat part C3), where real commits matter:
 * the answer is the error, with the browser's row and its cookie as they were, so the guest can
 * press again, and the same call once the cause is gone answers 204 and clears the cookie. The
 * rest of `closeGuestChats` is tests/functional/messaging/close_guest_chats.spec.ts.
 *
 * - T-SEC-046, the browser's row held past the 5-second lock timeout of `withTx` (a start, a send of
 *   a browser with a verified email, a request for a code or a try of the same browser holds it):
 *   409 `CONFLICT` with `Retry-After`, no `Set-Cookie` of the chat cookie, the row kept.
 * - T-SEC-046, a delete that the database refuses with another error (a trigger, which answers at
 *   once): 500 `INTERNAL`, no `Set-Cookie` of the chat cookie, the row kept.
 *
 * Every test deletes what it committed (`cleanup`), as the migrator.
 */

const CLOSE = '/api/v1/conversations/browser'

type Made = { visitors: string[] }

async function newBrowser(made: Made, verifiedEmail: string | null = null): Promise<ChatVisitor> {
  const browser = verifiedEmail ? await verifiedVisitor(verifiedEmail) : await chatVisitor()
  made.visitors.push(browser.id)
  return browser
}

async function cleanup(made: Made) {
  if (made.visitors.length > 0) {
    await db
      .connection(MIGRATOR_CONNECTION)
      .from('chat_visitors')
      .whereIn('id', made.visitors)
      .delete()
  }
  await forgetMade()
  await forgetChatGuests()
}

const rowOf = (id: string) => db.from('chat_visitors').where('id', id).first()

// Whether a response clears the chat cookie, which is the one line that names it.
const clearsCookie = (response: { headers: Headers }) =>
  chatCookies(response).some(
    (line) => line.startsWith(`${chatCookieNow()}=;`) && /Expires=Thu, 01 Jan 1970/i.test(line)
  )

async function release(trx: TransactionClientContract) {
  if (!trx.isCompleted) await trx.rollback()
}

// The email of the one browser whose row the trigger below refuses to delete.
const REFUSED_EMAIL = 'zz-refuse-close@example.com'

/*
 * The statements of a trigger, made as the migrator, that refuses the delete of the row of the
 * browser with `REFUSED_EMAIL` with an error of SQLSTATE P0001, which is no lost lock race. The
 * app role owns no table, so a test cannot add one itself. They replace what a killed run left.
 */
const REFUSE = {
  create: [
    `CREATE OR REPLACE FUNCTION zz_refuse_close_chat_visitor() RETURNS trigger LANGUAGE plpgsql AS $$
     BEGIN RAISE EXCEPTION 'refused' USING ERRCODE = 'P0001'; END $$`,
    `CREATE OR REPLACE TRIGGER zz_refuse_close_chat_visitor BEFORE DELETE ON chat_visitors
       FOR EACH ROW WHEN (OLD.verified_email = 'zz-refuse-close@example.com')
       EXECUTE FUNCTION zz_refuse_close_chat_visitor()`,
  ],
  drop: [
    'DROP TRIGGER IF EXISTS zz_refuse_close_chat_visitor ON chat_visitors',
    'DROP FUNCTION IF EXISTS zz_refuse_close_chat_visitor()',
  ],
} as const

// Runs `run` with the trigger in place and drops it afterwards, also when `run` throws: it would refuse the clean-up too.
async function whileRefused<T>(run: () => Promise<T>) {
  const migrator = db.connection(MIGRATOR_CONNECTION)
  try {
    for (const statement of REFUSE.create) await migrator.rawQuery(statement)
    return await run()
  } finally {
    for (const statement of REFUSE.drop) await migrator.rawQuery(statement)
  }
}

test.group('T-SEC-046 a close whose delete fails', () => {
  test('T-SEC-046 with the browser’s row held past the lock timeout a close answers 409 CONFLICT with Retry-After, keeps the row and sets no cookie, and the same call after the lock is gone answers 204', async ({
    assert,
  }) => {
    const made: Made = { visitors: [] }
    try {
      const x = await newBrowser(made)
      const client = await visitor()

      const holder = await db.transaction()
      await holder.rawQuery('SELECT id FROM chat_visitors WHERE id = ? FOR UPDATE', [x.id])
      let refused: Awaited<ReturnType<typeof callWith>>
      try {
        refused = await callWith(client, x.token, 'DELETE', CLOSE)
      } finally {
        await release(holder)
      }

      assert.equal(refused.status, 409, refused.text)
      assert.equal(refused.body.code, 'CONFLICT')
      assert.isNotNull(refused.headers.get('retry-after'))
      assert.lengthOf(chatCookies(refused), 0, 'the cookie is kept, so the guest can press again')
      assert.isNotNull(await rowOf(x.id), 'the row is kept')

      // Nothing holds it now: the same call deletes the row and clears the cookie.
      const again = await callWith(client, x.token, 'DELETE', CLOSE)
      assert.equal(again.status, 204, again.text)
      assert.isTrue(clearsCookie(again))
      assert.isNull(await rowOf(x.id))
    } finally {
      await cleanup(made)
    }
  }).timeout(30_000)

  test('T-SEC-046 with a delete the database refuses a close answers 500 INTERNAL, keeps the row and sets no cookie, and the same call after the cause is gone answers 204', async ({
    assert,
  }) => {
    const made: Made = { visitors: [] }
    try {
      const x = await newBrowser(made, REFUSED_EMAIL)
      const client = await visitor()

      const refused = await whileRefused(() => callWith(client, x.token, 'DELETE', CLOSE))
      assert.equal(refused.status, 500, refused.text)
      assert.equal(refused.body.code, 'INTERNAL')
      assert.lengthOf(chatCookies(refused), 0, 'a failed close never carries the clearing line')
      assert.isNotNull(await rowOf(x.id), 'the row is kept')

      const again = await callWith(client, x.token, 'DELETE', CLOSE)
      assert.equal(again.status, 204, again.text)
      assert.isTrue(clearsCookie(again))
      assert.isNull(await rowOf(x.id))
    } finally {
      await cleanup(made)
    }
  }).timeout(30_000)
})
