import { test } from '@japa/runner'
import { randomUUID } from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import type { Assert } from '@japa/assert'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { MIGRATOR_CONNECTION } from '#tests/support/database'
import {
  accepted,
  conversationValues,
  guestConversationValues,
  insertConversation,
  insertGuestConversation,
  insertShop,
  insertUser,
  insertVisitor,
  refused,
  type Row,
} from '#tests/support/schema_rows'

/*
 * T-SHOP-123 (docs/04a §14.4, §14.8, §14.9; chat part C4): the columns and the two tables of chat's
 * reply emails. `conversations` gains four columns, all nullable or with a constant default, so the
 * previous release goes on inserting conversations and moving them into accounts;
 * `chat_visitor_openings` holds the chats that an emailed link has opened in a guest browser, and
 * `shop_chat_emails` the shop's side of the emails, one row per shop.
 *
 * Rows are inserted directly, as the runtime would, and each test is rolled back. Every expected
 * refusal runs in its own savepoint and asserts the SQLSTATE and the constraint name; valid rows
 * are accepted first, so each refusal is about the one thing it breaks. The last test runs the
 * five migrations of this part down and up again as the migrator, in a transaction it rolls back.
 */

function into(table: string, values: Row) {
  return (trx: TransactionClientContract) => trx.table(table).insert(values)
}

// The columns of an opening of `conversationId` in browser `visitorId` (docs/04a §14.8), valid for a week.
function openingValues(visitorId: string, conversationId: string, values: Row = {}): Row {
  return {
    visitor_id: visitorId,
    conversation_id: conversationId,
    expires_at: db.raw(`now() + interval '7 days'`),
    ...values,
  }
}

async function openingsOf(visitorIds: string[]) {
  const rows = await db
    .from('chat_visitor_openings')
    .whereIn('visitor_id', visitorIds)
    .select('visitor_id', 'conversation_id')
  return rows.map((row) => `${row.visitor_id} ${row.conversation_id}`).sort()
}

test.group('T-SHOP-123 the columns of conversations', () => {
  test('T-SHOP-123 a conversation inserted as the previous release inserts it is accepted, for an account and for a guest, with the new columns at their defaults', async ({
    assert,
  }) => {
    const shopId = await insertShop()
    // Neither helper names a column of this part.
    const account = await insertConversation(shopId)
    const guest = await insertGuestConversation(shopId)

    for (const id of [account.id, guest.id]) {
      const row = await db.from('conversations').where('id', id).firstOrFail()
      assert.strictEqual(row.customer_unproved_emails, 0)
      assert.isNull(row.customer_emailed_at)
      assert.isNull(row.customer_emails_stopped_at)
      assert.isNull(row.guest_email_proved_at)
    }
  })

  test('T-SHOP-123 the four columns have the types, nulls and defaults of docs/04a §14.4', async ({
    assert,
  }) => {
    const { rows } = await db.rawQuery(
      `SELECT column_name, data_type, is_nullable, column_default
         FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'conversations'
          AND column_name IN ('customer_emailed_at', 'customer_emails_stopped_at',
                              'customer_unproved_emails', 'guest_email_proved_at')
        ORDER BY column_name`
    )
    assert.deepEqual(
      (
        rows as {
          column_name: string
          data_type: string
          is_nullable: string
          column_default: string | null
        }[]
      ).map((row) => [row.column_name, row.data_type, row.is_nullable, row.column_default]),
      [
        ['customer_emailed_at', 'timestamp with time zone', 'YES', null],
        ['customer_emails_stopped_at', 'timestamp with time zone', 'YES', null],
        ['customer_unproved_emails', 'smallint', 'NO', '0'],
        ['guest_email_proved_at', 'timestamp with time zone', 'YES', null],
      ]
    )
  })

  test('T-SHOP-123 a negative customer_unproved_emails is refused by conversations_unproved_emails_check (23514)', async ({
    assert,
  }) => {
    const shopId = await insertShop()
    const userId = await insertUser()
    const asAccount = (count: number) =>
      into('conversations', conversationValues(shopId, userId, { customer_unproved_emails: count }))
    const asGuest = (count: number) =>
      into('conversations', guestConversationValues(shopId, { customer_unproved_emails: count }))

    await accepted(assert, asAccount(0), "an account's conversation with 0")
    await accepted(assert, asAccount(3), "an account's conversation with 3")
    await accepted(assert, asGuest(0), "a guest's conversation with 0")
    await accepted(assert, asGuest(3), "a guest's conversation with 3")
    const check = { code: '23514', constraint: 'conversations_unproved_emails_check' }
    await refused(assert, asAccount(-1), check, "an account's conversation with -1")
    await refused(assert, asGuest(-1), check, "a guest's conversation with -1")

    const existing = await insertConversation(shopId)
    await refused(
      assert,
      (trx) =>
        trx.from('conversations').where('id', existing.id).update({ customer_unproved_emails: -1 }),
      check,
      'a count moved below zero'
    )
  })

  test('T-SHOP-123 the check is validated, so it holds for the rows that existed before it', async ({
    assert,
  }) => {
    const row = await db
      .from('pg_constraint')
      .where('conname', 'conversations_unproved_emails_check')
      .select('convalidated')
      .first()
    assert.isNotNull(row, 'the constraint exists')
    assert.isTrue(row!.convalidated, 'left NOT VALID: its validate file did not run')
  })

  test('T-SHOP-123 the new columns are no term of conversations_customer_check (a proved address stays when the chat moves into an account)', async ({
    assert,
  }) => {
    const shopId = await insertShop()
    const userId = await insertUser()
    const carrying = {
      guest_email_proved_at: db.raw('now()'),
      customer_emailed_at: db.raw('now()'),
      customer_emails_stopped_at: db.raw('now()'),
      customer_unproved_emails: 2,
    }
    await accepted(
      assert,
      into('conversations', guestConversationValues(shopId, carrying)),
      "a guest's conversation that carries all four"
    )
    await accepted(
      assert,
      into('conversations', conversationValues(shopId, userId, carrying)),
      "an account's conversation that carries all four"
    )

    // The move into an account, as the previous release makes it: the guest columns cleared, the
    // new ones not named.
    const guest = await insertGuestConversation(shopId, carrying)
    await db.from('conversations').where('id', guest.id).update({
      customer_user_id: userId,
      guest_name: null,
      guest_email: null,
      started_visitor_id: null,
      guest_age_confirmed_at: null,
      guest_notice_version: null,
    })
    const moved = await db.from('conversations').where('id', guest.id).firstOrFail()
    assert.equal(moved.customer_user_id, userId)
    assert.isNotNull(moved.guest_email_proved_at, 'the move leaves the proof as it is')
    assert.strictEqual(moved.customer_unproved_emails, 2)
  })
})

test.group('T-SHOP-123 chat_visitor_openings', () => {
  test('T-SHOP-123 a second opening of one browser and conversation is refused (23505), another pair is accepted', async ({
    assert,
  }) => {
    const shopId = await insertShop()
    const conversation = await insertGuestConversation(shopId)
    const other = await insertGuestConversation(shopId)
    const visitorId = await insertVisitor()
    const otherVisitorId = await insertVisitor()
    await db.table('chat_visitor_openings').insert(openingValues(visitorId, conversation.id))

    await refused(
      assert,
      into('chat_visitor_openings', openingValues(visitorId, conversation.id)),
      { code: '23505', constraint: 'chat_visitor_openings_pkey' },
      'the same browser and conversation'
    )
    await accepted(
      assert,
      into('chat_visitor_openings', openingValues(visitorId, other.id)),
      'the same browser, another conversation'
    )
    await accepted(
      assert,
      into('chat_visitor_openings', openingValues(otherVisitorId, conversation.id)),
      'another browser, the same conversation'
    )
  })

  test('T-SHOP-123 the primary key is the ON CONFLICT target of a press, and the later expiry wins', async ({
    assert,
  }) => {
    const shopId = await insertShop()
    const conversation = await insertGuestConversation(shopId)
    const visitorId = await insertVisitor()
    const press = (expiresAt: string) =>
      db.rawQuery(
        `INSERT INTO chat_visitor_openings (visitor_id, conversation_id, expires_at)
         VALUES (?, ?, ?::timestamptz)
         ON CONFLICT (visitor_id, conversation_id)
         DO UPDATE SET expires_at = GREATEST(chat_visitor_openings.expires_at, EXCLUDED.expires_at)`,
        [visitorId, conversation.id, expiresAt]
      )

    await press('2027-01-10T10:00:00.000000Z')
    await press('2027-01-05T10:00:00.000000Z')
    await press('2027-01-12T10:00:00.000000Z')
    await press('2027-01-11T10:00:00.000000Z')

    const rows = await db.from('chat_visitor_openings').where('visitor_id', visitorId)
    assert.lengthOf(rows, 1)
    assert.equal((rows[0].expires_at as Date).toISOString(), '2027-01-12T10:00:00.000Z')
  })

  test('T-SHOP-123 a browser and a conversation must exist (23503), and the expiry is required (23502)', async ({
    assert,
  }) => {
    const shopId = await insertShop()
    const conversation = await insertGuestConversation(shopId)
    const visitorId = await insertVisitor()
    await accepted(
      assert,
      into('chat_visitor_openings', openingValues(visitorId, conversation.id)),
      'a known browser and conversation'
    )

    await refused(
      assert,
      into('chat_visitor_openings', openingValues(randomUUID(), conversation.id)),
      { code: '23503', constraint: 'chat_visitor_openings_visitor_fkey' },
      'an unknown browser'
    )
    await refused(
      assert,
      into('chat_visitor_openings', openingValues(visitorId, randomUUID())),
      { code: '23503', constraint: 'chat_visitor_openings_conversation_fkey' },
      'an unknown conversation'
    )
    await refused(
      assert,
      into(
        'chat_visitor_openings',
        openingValues(visitorId, conversation.id, { expires_at: null })
      ),
      { code: '23502', message: /"expires_at"/ },
      'no expiry'
    )
  })

  test("T-SHOP-123 deleting a browser's row deletes its openings, and deleting a conversation deletes its openings, and no other", async ({
    assert,
  }) => {
    const shopId = await insertShop()
    const first = await insertGuestConversation(shopId)
    const second = await insertGuestConversation(shopId)
    const a = await insertVisitor()
    const b = await insertVisitor()
    await db
      .table('chat_visitor_openings')
      .insert([
        openingValues(a, first.id),
        openingValues(a, second.id),
        openingValues(b, first.id),
        openingValues(b, second.id),
      ])
    assert.sameMembers(
      await openingsOf([a, b]),
      [`${a} ${first.id}`, `${a} ${second.id}`, `${b} ${first.id}`, `${b} ${second.id}`],
      'four openings'
    )

    await db.from('chat_visitors').where('id', a).delete()
    assert.sameMembers(
      await openingsOf([a, b]),
      [`${b} ${first.id}`, `${b} ${second.id}`],
      "browser a's openings go with it, browser b's stay"
    )

    await db.from('conversations').where('id', second.id).delete()
    assert.deepEqual(
      await openingsOf([a, b]),
      [`${b} ${first.id}`],
      "the deleted conversation's opening goes with it, the other chat's stays"
    )
    assert.isNotNull(await db.from('chat_visitors').where('id', b).first(), 'browser b stays')
  })

  test("T-SHOP-123 the index of a conversation's cascade exists", async ({ assert }) => {
    const { rows } = await db.rawQuery(
      `SELECT indexdef FROM pg_indexes WHERE indexname = 'chat_visitor_openings_conversation_idx'`
    )
    assert.lengthOf(rows, 1)
    assert.match((rows[0].indexdef as string).replace(/\s+/g, ' '), /\(conversation_id\)$/)
  })
})

test.group('T-SHOP-123 shop_chat_emails', () => {
  test('T-SHOP-123 a shop has one row (23505), and the row starts with no email claimed and none stopped', async ({
    assert,
  }) => {
    const shopId = await insertShop()
    const otherShopId = await insertShop()
    await db.table('shop_chat_emails').insert({ shop_id: shopId })

    const row = await db.from('shop_chat_emails').where('shop_id', shopId).firstOrFail()
    assert.isNull(row.emailed_at)
    assert.isNull(row.stopped_at)
    assert.isNotNull(row.created_at)
    assert.isNotNull(row.updated_at)

    await refused(
      assert,
      into('shop_chat_emails', { shop_id: shopId }),
      { code: '23505', constraint: 'shop_chat_emails_pkey' },
      'a second row of one shop'
    )
    await accepted(
      assert,
      into('shop_chat_emails', { shop_id: otherShopId }),
      'a row of another shop'
    )
  })

  test('T-SHOP-123 a shop must exist (23503), and a shop with a row cannot be deleted (23001)', async ({
    assert,
  }) => {
    const shopId = await insertShop()
    await refused(
      assert,
      into('shop_chat_emails', { shop_id: randomUUID() }),
      { code: '23503', constraint: 'shop_chat_emails_shop_fkey' },
      'an unknown shop'
    )

    await db.table('shop_chat_emails').insert({ shop_id: shopId })
    await refused(
      assert,
      (trx) => trx.from('shops').where('id', shopId).delete(),
      { code: '23001', constraint: 'shop_chat_emails_shop_fkey' },
      'delete the shop of a row'
    )
  })

  test('T-SHOP-123 the trigger shop_chat_emails_set_updated_at moves updated_at on every update', async ({
    assert,
  }) => {
    const shopId = await insertShop()
    const past = '2020-01-01T00:00:00.000Z'
    await db.table('shop_chat_emails').insert({ shop_id: shopId, updated_at: past })

    await db
      .from('shop_chat_emails')
      .where('shop_id', shopId)
      .update({ emailed_at: db.raw('now()') })

    const row = await db.from('shop_chat_emails').where('shop_id', shopId).firstOrFail()
    assert.isAbove((row.updated_at as Date).getTime(), Date.parse(past))
    assert.isAbove((row.emailed_at as Date).getTime(), Date.parse(past))
  })
})

// What the database says about the two roles' rights on the two tables, as `shape` reads them.
const ROLES = ['dripnepal_app', 'dripnepal_readonly']
const TABLES = ['chat_visitor_openings', 'shop_chat_emails']
const PRIVILEGES = ['SELECT', 'INSERT', 'UPDATE', 'DELETE']

// The roles that exist: a developer's database may lack them, and then there is nothing to check.
async function existingRoles(client: Pick<TransactionClientContract, 'rawQuery'>) {
  const { rows } = await client.rawQuery(
    `SELECT rolname FROM pg_roles WHERE rolname IN (?, ?)`,
    ROLES
  )
  const found = (rows as { rolname: string }[]).map((row) => row.rolname)
  return ROLES.filter((role) => found.includes(role))
}

// The privileges of `role` on `table` among SELECT, INSERT, UPDATE and DELETE.
async function privilegesOf(
  client: Pick<TransactionClientContract, 'rawQuery'>,
  role: string,
  table: string
) {
  const granted: string[] = []
  for (const privilege of PRIVILEGES) {
    const { rows } = await client.rawQuery(`SELECT has_table_privilege(?, ?, ?) AS granted`, [
      role,
      table,
      privilege,
    ])
    if (rows[0].granted) granted.push(privilege)
  }
  return granted
}

test.group('T-SHOP-123 grants', () => {
  test('T-SHOP-123 the app role reads and writes both tables, the read-only role reads shop_chat_emails and nothing of chat_visitor_openings', async ({
    assert,
  }) => {
    const roles = await existingRoles(db)
    // A database without the roles (a developer's) has nothing to check.
    if (roles.includes('dripnepal_app')) {
      for (const table of TABLES) {
        assert.deepEqual(await privilegesOf(db, 'dripnepal_app', table), PRIVILEGES, `app ${table}`)
      }
    }
    if (roles.includes('dripnepal_readonly')) {
      assert.deepEqual(await privilegesOf(db, 'dripnepal_readonly', 'shop_chat_emails'), ['SELECT'])
      assert.deepEqual(await privilegesOf(db, 'dripnepal_readonly', 'chat_visitor_openings'), [])
    }
  })
})

// The five files of this part, in order (database/migrations/).
const MIGRATIONS = [
  '1797394206031_alter_conversations_waiting_emails',
  '1797394206531_validate_conversations_unproved_emails_check',
  '1797394207031_create_chat_visitor_openings',
  '1797394207531_create_shop_chat_emails',
  '1797394208031_grant_chat_email_tables',
]

// Runs one file's `up()` or `down()` on `client`, as the migration runner does (a schema class is
// built with the client of its transaction and runs once).
async function run(client: TransactionClientContract, file: string, direction: 'up' | 'down') {
  const { default: Schema } = await import(`#database/migrations/${file}`)
  const migration = new Schema(client, file, false)
  await (direction === 'up' ? migration.execUp() : migration.execDown())
}

// What the catalogue says about the objects of this part, read on `client`.
async function shape(client: TransactionClientContract) {
  const lines = async (sql: string, bindings: string[] = []) => {
    const { rows } = await client.rawQuery(sql, bindings)
    // Sorted here, so the order does not depend on the database's collation.
    return (rows as { line: string }[]).map((row) => row.line).sort()
  }
  const tables = await lines(
    `SELECT relname AS line FROM pg_class
      WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND relname IN (?, ?)
      ORDER BY 1`,
    TABLES
  )
  const grants: string[] = []
  for (const role of await existingRoles(client)) {
    for (const table of tables) {
      const granted = await privilegesOf(client, role, table)
      grants.push(`${role} on ${table}: ${granted.join(' ')}`)
    }
  }
  return {
    tables,
    columns: await lines(
      `SELECT column_name || ': ' || data_type || ', ' ||
              CASE is_nullable WHEN 'YES' THEN 'null' ELSE 'not null' END ||
              ', default ' || COALESCE(column_default, 'none') AS line
         FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'conversations'
          AND column_name IN ('customer_emailed_at', 'customer_emails_stopped_at',
                              'customer_unproved_emails', 'guest_email_proved_at')
        ORDER BY column_name`
    ),
    // The name, whether it is validated and, for a foreign key, what a delete does (c cascade, r restrict).
    constraints: await lines(
      `SELECT conname || ' ' || CASE WHEN convalidated THEN 'valid' ELSE 'not valid' END || ' ' ||
              CASE WHEN contype = 'f' THEN confdeltype::text ELSE '-' END AS line
         FROM pg_constraint
        WHERE conname IN ('conversations_unproved_emails_check', 'chat_visitor_openings_pkey',
                          'chat_visitor_openings_visitor_fkey',
                          'chat_visitor_openings_conversation_fkey', 'shop_chat_emails_pkey',
                          'shop_chat_emails_shop_fkey')
        ORDER BY conname`
    ),
    indexes: await lines(
      `SELECT indexname AS line FROM pg_indexes
        WHERE indexname IN ('chat_visitor_openings_conversation_idx', 'chat_visitor_openings_pkey',
                            'shop_chat_emails_pkey')
        ORDER BY 1`
    ),
    triggers: await lines(
      `SELECT tgname AS line FROM pg_trigger
        WHERE tgname = 'shop_chat_emails_set_updated_at' AND NOT tgisinternal`
    ),
    grants,
  }
}

const COLUMNS_AFTER_UP = [
  'customer_emailed_at: timestamp with time zone, null, default none',
  'customer_emails_stopped_at: timestamp with time zone, null, default none',
  'customer_unproved_emails: smallint, not null, default 0',
  'guest_email_proved_at: timestamp with time zone, null, default none',
]
const CONSTRAINTS_AFTER_UP = [
  'chat_visitor_openings_conversation_fkey valid c',
  'chat_visitor_openings_pkey valid -',
  'chat_visitor_openings_visitor_fkey valid c',
  'conversations_unproved_emails_check valid -',
  'shop_chat_emails_pkey valid -',
  'shop_chat_emails_shop_fkey valid r',
]

// The shape of the database with this part's files applied, as `shape` reads it.
function assertShape(assert: Assert, found: Awaited<ReturnType<typeof shape>>, roles: string[]) {
  assert.deepEqual(found.tables, TABLES, 'both tables exist')
  assert.deepEqual(found.columns, COLUMNS_AFTER_UP, 'the four columns exist')
  assert.deepEqual(found.constraints, CONSTRAINTS_AFTER_UP, 'the constraints exist, validated')
  assert.deepEqual(found.indexes, [
    'chat_visitor_openings_conversation_idx',
    'chat_visitor_openings_pkey',
    'shop_chat_emails_pkey',
  ])
  assert.deepEqual(found.triggers, ['shop_chat_emails_set_updated_at'])
  const expected: string[] = []
  if (roles.includes('dripnepal_app')) {
    expected.push(
      'dripnepal_app on chat_visitor_openings: SELECT INSERT UPDATE DELETE',
      'dripnepal_app on shop_chat_emails: SELECT INSERT UPDATE DELETE'
    )
  }
  if (roles.includes('dripnepal_readonly')) {
    expected.push(
      'dripnepal_readonly on chat_visitor_openings: ',
      'dripnepal_readonly on shop_chat_emails: SELECT'
    )
  }
  assert.sameMembers(found.grants, expected, 'the grants')
}

test.group('T-SHOP-123 migrations run down and up', () => {
  test('T-SHOP-123 the five files run down and up again', async ({ assert }) => {
    // As the migrator, in a transaction that is rolled back whatever happens: the tests run as
    // `dripnepal_app`, which may not alter tables, and nothing here may outlive the test.
    const migrator = await db.connection(MIGRATOR_CONNECTION).transaction()
    try {
      const roles = await existingRoles(migrator)
      const before = await shape(migrator)
      assertShape(assert, before, roles)

      for (const file of [...MIGRATIONS].reverse()) {
        await run(migrator, file, 'down')
        if (file.endsWith('_grant_chat_email_tables')) {
          const revoked = await shape(migrator)
          assert.sameMembers(
            revoked.grants,
            roles.flatMap((role) => TABLES.map((table) => `${role} on ${table}: `)),
            'down revokes every privilege while the tables exist'
          )
        }
      }
      const down = await shape(migrator)
      assert.deepEqual(down.tables, [], 'down drops both tables')
      assert.deepEqual(down.columns, [], 'down drops the four columns')
      assert.deepEqual(down.constraints, [], 'down drops the constraints')
      assert.deepEqual(down.indexes, [], 'down drops the indexes')
      assert.deepEqual(down.triggers, [], 'down drops the trigger')

      for (const file of MIGRATIONS) await run(migrator, file, 'up')
      const up = await shape(migrator)
      assertShape(assert, up, roles)
      assert.deepEqual(up, before, 'up after down gives the shape it started with')
    } finally {
      await migrator.rollback()
    }
  })
})
