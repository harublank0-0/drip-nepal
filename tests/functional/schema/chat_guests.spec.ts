import { test } from '@japa/runner'
import { randomBytes, randomUUID } from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import type { Assert } from '@japa/assert'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { MIGRATOR_CONNECTION } from '#tests/support/database'
import {
  accepted,
  conversationValues,
  emailCodeValues,
  guestConversationValues,
  guestMessageValues,
  insertConversation,
  insertGuestConversation,
  insertShop,
  insertUser,
  insertVisitor,
  messageValues,
  refused,
  visitorValues,
  type Row,
} from '#tests/support/schema_rows'

/*
 * T-SHOP-122 (docs/04a §14.4 to §14.7; chat part C3): the guest side of the
 * chat tables. `chat_visitors` is a guest browser, found by the hash of its
 * cookie; `chat_email_codes` holds the codes that prove it owns an email; a
 * conversation has an account or a guest's four columns, never both and never
 * neither; the author of a customer's message may be missing, the shop's never.
 * `guest_chats_per_network_hour` is tested with the other settings in
 * `platform_settings.spec.ts` (T-ADM-102), and the CHECKs that make a value
 * required also have their cases in `state_checks.spec.ts` (T-ARCH-015).
 *
 * Rows are inserted directly, as the runtime would, and each test is rolled
 * back. Every expected refusal runs in its own savepoint and asserts the
 * SQLSTATE and the constraint name; valid rows are accepted first, so each
 * refusal is about the one thing it breaks. The last test runs the migrations
 * of this part down and up again as the migrator, in a transaction it rolls
 * back.
 */

function into(table: string, values: Row) {
  return (trx: TransactionClientContract) => trx.table(table).insert(values)
}

// An email of `length` characters, all lower case: `a…a@example.com`.
function emailOfLength(length: number) {
  return `${'a'.repeat(length - '@example.com'.length)}@example.com`
}

async function countOf(table: string, column: string, id: string) {
  const [{ count }] = await db.from(table).where(column, id).count('* as count')
  return Number(count)
}

test.group('T-SHOP-122 chat_visitors', () => {
  test('T-SHOP-122 token_hash is 32 bytes (23514) and unique (23505)', async ({ assert }) => {
    const hash = randomBytes(32)
    await accepted(assert, into('chat_visitors', visitorValues({ token_hash: hash })), '32 bytes')
    for (const length of [0, 31, 33]) {
      await refused(
        assert,
        into('chat_visitors', visitorValues({ token_hash: randomBytes(length) })),
        { code: '23514', constraint: 'chat_visitors_token_hash_check' },
        `${length} bytes`
      )
    }

    await db.table('chat_visitors').insert(visitorValues({ token_hash: hash }))
    await refused(
      assert,
      into('chat_visitors', visitorValues({ token_hash: hash })),
      { code: '23505', constraint: 'chat_visitors_token_hash_key' },
      'the same cookie hash again'
    )
  })

  test('T-SHOP-122 a new visitor has a time of creation and of last use, and no verified email', async ({
    assert,
  }) => {
    const visitorId = await insertVisitor()
    const { rows } = await db.rawQuery(
      `SELECT created_at = now() AS created_now, last_seen_at = now() AS seen_now,
              verified_email, verified_at
         FROM chat_visitors WHERE id = ?`,
      [visitorId]
    )
    assert.isTrue(rows[0].created_now, 'created_at defaults to now()')
    assert.isTrue(rows[0].seen_now, 'last_seen_at defaults to now()')
    assert.isNull(rows[0].verified_email)
    assert.isNull(rows[0].verified_at)
  })

  test('T-SHOP-122 verified_email and verified_at are set together or not at all (23514)', async ({
    assert,
  }) => {
    await accepted(assert, into('chat_visitors', visitorValues()), 'neither')
    await accepted(
      assert,
      into(
        'chat_visitors',
        visitorValues({ verified_email: 'guest@example.com', verified_at: db.raw('now()') })
      ),
      'both'
    )
    await refused(
      assert,
      into('chat_visitors', visitorValues({ verified_email: 'guest@example.com' })),
      { code: '23514', constraint: 'chat_visitors_verified_check' },
      'an email with no time'
    )
    await refused(
      assert,
      into('chat_visitors', visitorValues({ verified_at: db.raw('now()') })),
      { code: '23514', constraint: 'chat_visitors_verified_check' },
      'a time with no email'
    )
  })

  test('T-SHOP-122 verified_email is lower case, 3 to 254 characters, without padding (23514)', async ({
    assert,
  }) => {
    const verified = (email: string) =>
      into('chat_visitors', visitorValues({ verified_email: email, verified_at: db.raw('now()') }))

    await accepted(assert, verified('a@b'), '3 characters')
    await accepted(assert, verified(emailOfLength(254)), '254 characters')
    const cases: [string, string][] = [
      ['2 characters', 'ab'],
      ['255 characters', emailOfLength(255)],
      ['capitals', 'Guest@Example.com'],
      ['a leading space', ' guest@example.com'],
      ['a trailing space', 'guest@example.com '],
    ]
    for (const [label, email] of cases) {
      await refused(
        assert,
        verified(email),
        { code: '23514', constraint: 'chat_visitors_verified_email_check' },
        label
      )
    }
  })
})

test.group('T-SHOP-122 chat_email_codes', () => {
  test('T-SHOP-122 code_hash is 32 bytes (23514)', async ({ assert }) => {
    const visitorId = await insertVisitor()
    await accepted(
      assert,
      into('chat_email_codes', emailCodeValues(visitorId, { code_hash: randomBytes(32) })),
      '32 bytes'
    )
    for (const length of [0, 31, 33]) {
      await refused(
        assert,
        into('chat_email_codes', emailCodeValues(visitorId, { code_hash: randomBytes(length) })),
        { code: '23514', constraint: 'chat_email_codes_code_hash_check' },
        `${length} bytes`
      )
    }
  })

  test('T-SHOP-122 attempts start at 0 and run to 5 (23514)', async ({ assert }) => {
    const visitorId = await insertVisitor()
    const [inserted] = await db
      .table('chat_email_codes')
      .insert(emailCodeValues(visitorId))
      .returning('attempts')
    assert.equal(inserted.attempts, 0, 'a new code has no tries')
    await db
      .from('chat_email_codes')
      .where('visitor_id', visitorId)
      .update({ consumed_at: db.raw('now()') })

    for (const attempts of [0, 5]) {
      await accepted(
        assert,
        into('chat_email_codes', emailCodeValues(visitorId, { attempts })),
        `${attempts} tries`
      )
    }
    for (const attempts of [-1, 6]) {
      await refused(
        assert,
        into('chat_email_codes', emailCodeValues(visitorId, { attempts })),
        { code: '23514', constraint: 'chat_email_codes_attempts_check' },
        `${attempts} tries`
      )
    }
  })

  test('T-SHOP-122 email is lower case and 3 to 254 characters (23514)', async ({ assert }) => {
    const visitorId = await insertVisitor()
    const asked = (email: string) => into('chat_email_codes', emailCodeValues(visitorId, { email }))

    await accepted(assert, asked('a@b'), '3 characters')
    await accepted(assert, asked(emailOfLength(254)), '254 characters')
    const cases: [string, string][] = [
      ['2 characters', 'ab'],
      ['255 characters', emailOfLength(255)],
      ['capitals', 'Guest@Example.com'],
      ['padding', ' guest@example.com'],
    ]
    for (const [label, email] of cases) {
      await refused(
        assert,
        asked(email),
        { code: '23514', constraint: 'chat_email_codes_email_check' },
        label
      )
    }
  })

  test('T-SHOP-122 a code belongs to a known visitor (23503)', async ({ assert }) => {
    await refused(
      assert,
      into('chat_email_codes', emailCodeValues(randomUUID())),
      { code: '23503', constraint: 'chat_email_codes_visitor_fkey' },
      'an unknown visitor'
    )
  })

  test('T-SHOP-122 a visitor has one unused code at a time (23505)', async ({ assert }) => {
    const visitorId = await insertVisitor()
    const otherVisitorId = await insertVisitor()
    await db.table('chat_email_codes').insert(emailCodeValues(visitorId))

    await refused(
      assert,
      into('chat_email_codes', emailCodeValues(visitorId)),
      { code: '23505', constraint: 'chat_email_codes_live_key' },
      'a second unused code'
    )
    // The key reads `consumed_at` only: an expired code that nobody used still blocks the next.
    await refused(
      assert,
      into(
        'chat_email_codes',
        emailCodeValues(visitorId, { expires_at: db.raw(`now() - interval '1 minute'`) })
      ),
      { code: '23505', constraint: 'chat_email_codes_live_key' },
      'a second code while the first is expired and unused'
    )
    await accepted(
      assert,
      into('chat_email_codes', emailCodeValues(otherVisitorId)),
      "another visitor's unused code"
    )

    // Using the code frees the visitor, and used codes never collide with each other.
    await db
      .from('chat_email_codes')
      .where('visitor_id', visitorId)
      .update({ consumed_at: db.raw('now()') })
    await accepted(
      assert,
      into('chat_email_codes', emailCodeValues(visitorId)),
      'an unused code after the first was used'
    )
    await accepted(
      assert,
      into('chat_email_codes', emailCodeValues(visitorId, { consumed_at: db.raw('now()') })),
      'a second used code'
    )
  })

  test("T-SHOP-122 deleting a visitor deletes its codes and no other visitor's", async ({
    assert,
  }) => {
    const visitorId = await insertVisitor()
    const otherVisitorId = await insertVisitor()
    await db.table('chat_email_codes').insert(emailCodeValues(visitorId))
    await db
      .table('chat_email_codes')
      .insert(emailCodeValues(visitorId, { consumed_at: db.raw('now()') }))
    await db.table('chat_email_codes').insert(emailCodeValues(otherVisitorId))
    assert.equal(await countOf('chat_email_codes', 'visitor_id', visitorId), 2)

    await db.from('chat_visitors').where('id', visitorId).delete()

    assert.equal(await countOf('chat_email_codes', 'visitor_id', visitorId), 0)
    assert.equal(await countOf('chat_email_codes', 'visitor_id', otherVisitorId), 1)
  })
})

test.group('T-SHOP-122 conversations', () => {
  const REQUIRED_GUEST_COLUMNS = [
    'guest_name',
    'guest_email',
    'guest_age_confirmed_at',
    'guest_notice_version',
  ] as const

  test("T-SHOP-122 an account's conversation has no guest column (23514)", async ({ assert }) => {
    const shopId = await insertShop()
    const userId = await insertUser()
    const visitorId = await insertVisitor()
    await accepted(
      assert,
      into('conversations', conversationValues(shopId, userId)),
      "an account's conversation"
    )

    const guestValues: [string, unknown][] = [
      ['guest_name', 'Sita Shrestha'],
      ['guest_email', 'sita@example.com'],
      ['started_visitor_id', visitorId],
      ['guest_age_confirmed_at', db.raw('now()')],
      ['guest_notice_version', '2026-12-18'],
    ]
    for (const [column, value] of guestValues) {
      await refused(
        assert,
        into('conversations', conversationValues(shopId, userId, { [column]: value })),
        { code: '23514', constraint: 'conversations_customer_check' },
        `an account's conversation with ${column}`
      )
    }
  })

  test("T-SHOP-122 a guest's conversation has the four guest columns and no account (23514)", async ({
    assert,
  }) => {
    const shopId = await insertShop()
    const visitorId = await insertVisitor()
    await accepted(
      assert,
      into('conversations', guestConversationValues(shopId, { started_visitor_id: visitorId })),
      "a guest's conversation"
    )
    // The visitor is null once its row was deleted, and a guest's conversation stays valid.
    await accepted(
      assert,
      into('conversations', guestConversationValues(shopId, { started_visitor_id: null })),
      'a guest conversation whose visitor is gone'
    )

    for (const column of REQUIRED_GUEST_COLUMNS) {
      await refused(
        assert,
        into(
          'conversations',
          guestConversationValues(shopId, { started_visitor_id: visitorId, [column]: null })
        ),
        { code: '23514', constraint: 'conversations_customer_check' },
        `a guest's conversation without ${column}`
      )
    }
  })

  test('T-SHOP-122 a conversation has one customer side, not both and not neither (23514)', async ({
    assert,
  }) => {
    const shopId = await insertShop()
    const userId = await insertUser()
    await refused(
      assert,
      into(
        'conversations',
        guestConversationValues(shopId, { customer_user_id: userId, started_visitor_id: null })
      ),
      { code: '23514', constraint: 'conversations_customer_check' },
      'an account and the four guest columns'
    )
    await refused(
      assert,
      into(
        'conversations',
        guestConversationValues(shopId, {
          guest_name: null,
          guest_email: null,
          guest_age_confirmed_at: null,
          guest_notice_version: null,
        })
      ),
      { code: '23514', constraint: 'conversations_customer_check' },
      'no account and no guest column'
    )
  })

  test('T-SHOP-122 guest_name has 1 to 80 characters (23514)', async ({ assert }) => {
    const shopId = await insertShop()
    const named = (name: string) =>
      into('conversations', guestConversationValues(shopId, { guest_name: name }))

    await accepted(assert, named('S'), '1 character')
    // char_length counts code points: 80 emoji are 80 characters, though 320 bytes.
    await accepted(assert, named('\u{1F600}'.repeat(80)), '80 code points')
    const cases: [string, string][] = [
      ['an empty name', ''],
      ['81 characters', 'a'.repeat(81)],
    ]
    for (const [label, name] of cases) {
      await refused(
        assert,
        named(name),
        { code: '23514', constraint: 'conversations_guest_name_check' },
        label
      )
    }
  })

  test('T-SHOP-122 guest_email is lower case and 3 to 254 characters (23514)', async ({
    assert,
  }) => {
    const shopId = await insertShop()
    const emailed = (email: string) =>
      into('conversations', guestConversationValues(shopId, { guest_email: email }))

    await accepted(assert, emailed('a@b'), '3 characters')
    await accepted(assert, emailed(emailOfLength(254)), '254 characters')
    const cases: [string, string][] = [
      ['2 characters', 'ab'],
      ['255 characters', emailOfLength(255)],
      ['capitals', 'Sita@Example.com'],
      ['padding', 'sita@example.com '],
    ]
    for (const [label, email] of cases) {
      await refused(
        assert,
        emailed(email),
        { code: '23514', constraint: 'conversations_guest_email_check' },
        label
      )
    }
  })

  test('T-SHOP-122 started_visitor_id is a known visitor (23503)', async ({ assert }) => {
    const shopId = await insertShop()
    await refused(
      assert,
      into('conversations', guestConversationValues(shopId, { started_visitor_id: randomUUID() })),
      { code: '23503', constraint: 'conversations_started_visitor_fkey' },
      'an unknown visitor'
    )
  })

  test('T-SHOP-122 deleting a visitor keeps its conversations and nulls their started_visitor_id', async ({
    assert,
  }) => {
    const shopId = await insertShop()
    const conversation = await insertGuestConversation(shopId)
    const other = await insertGuestConversation(shopId)

    await db.from('chat_visitors').where('id', conversation.startedVisitorId!).delete()

    const rows = await db
      .from('conversations')
      .whereIn('id', [conversation.id, other.id])
      .select('id', 'started_visitor_id', 'guest_name', 'customer_user_id')
    const byId = new Map(rows.map((row) => [row.id as string, row]))
    assert.isNull(byId.get(conversation.id)!.started_visitor_id, 'the deleted visitor is nulled')
    assert.equal(byId.get(conversation.id)!.guest_name, 'Sita Shrestha', 'the guest side stays')
    assert.isNull(byId.get(conversation.id)!.customer_user_id)
    assert.equal(byId.get(other.id)!.started_visitor_id, other.startedVisitorId)
  })

  test("T-SHOP-122 the queries' indexes exist, partial on the guest columns", async ({
    assert,
  }) => {
    const indexdef = async (name: string) => {
      const { rows } = await db.rawQuery(`SELECT indexdef FROM pg_indexes WHERE indexname = ?`, [
        name,
      ])
      assert.lengthOf(rows, 1, `${name} exists`)
      return (rows[0].indexdef as string).replace(/\s+/g, ' ')
    }

    const live = await indexdef('chat_email_codes_live_key')
    assert.match(live, /^CREATE UNIQUE INDEX /)
    assert.match(live, /\(visitor_id\) WHERE \(consumed_at IS NULL\)$/)

    const visitor = await indexdef('conversations_visitor_idx')
    assert.match(
      visitor,
      /\(started_visitor_id, last_message_at DESC, id DESC\) WHERE \(started_visitor_id IS NOT NULL\)$/
    )

    const email = await indexdef('conversations_guest_email_idx')
    assert.match(
      email,
      /\(guest_email, last_message_at DESC, id DESC\) WHERE \(customer_user_id IS NULL\)$/
    )
  })
})

test.group('T-SHOP-122 conversation messages', () => {
  test("T-SHOP-122 a customer's message may have no author, a shop's message must (23514)", async ({
    assert,
  }) => {
    const shopId = await insertShop()
    const guest = await insertGuestConversation(shopId)
    const account = await insertConversation(shopId)
    const memberUserId = await insertUser()

    await accepted(
      assert,
      into('conversation_messages', guestMessageValues(guest)),
      "a guest's message with no author"
    )
    // A conversation moved into an account keeps the null authors of its guest's messages.
    await accepted(
      assert,
      into('conversation_messages', guestMessageValues(account)),
      "a customer's message with no author in an account's conversation"
    )
    await accepted(
      assert,
      into(
        'conversation_messages',
        guestMessageValues(guest, { author_side: 'shop', author_user_id: memberUserId })
      ),
      "a shop member's answer to a guest"
    )
    await accepted(
      assert,
      into('conversation_messages', messageValues(account)),
      "a signed-in customer's message with its author"
    )

    await refused(
      assert,
      into('conversation_messages', guestMessageValues(guest, { author_side: 'shop' })),
      { code: '23514', constraint: 'conversation_messages_author_check' },
      "a shop's answer with no author"
    )
  })
})

test.group('T-SHOP-122 constraints on rows that exist, and grants', () => {
  test('T-SHOP-122 every constraint this part added is validated', async ({ assert }) => {
    const names = [
      'conversations_started_visitor_fkey',
      'conversations_guest_name_check',
      'conversations_guest_email_check',
      'conversations_customer_check',
      'conversation_messages_author_check',
      'platform_settings_value_check',
    ]
    const rows = await db
      .from('pg_constraint')
      .whereIn('conname', names)
      .select('conname', 'convalidated')
    assert.sameMembers(
      rows.map((row) => row.conname as string),
      names,
      'each constraint exists'
    )
    assert.deepEqual(
      rows.filter((row) => !row.convalidated).map((row) => row.conname),
      [],
      'a constraint left NOT VALID: its validate file did not run'
    )
  })

  test('T-SHOP-122 the app role reads and writes both tables, the read-only role reads neither', async ({
    assert,
  }) => {
    const granted = async (role: string, table: string, privilege: string) => {
      const { rows } = await db.rawQuery(`SELECT has_table_privilege(?, ?, ?) AS granted`, [
        role,
        table,
        privilege,
      ])
      return rows[0].granted as boolean
    }
    const { rows: roles } = await db.rawQuery(
      `SELECT current_user AS app,
              EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'dripnepal_readonly') AS readonly`
    )
    for (const table of ['chat_visitors', 'chat_email_codes']) {
      // The tests run as the web process's role (docs/09 §6.1 "Test roles").
      for (const privilege of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
        assert.isTrue(await granted(roles[0].app, table, privilege), `app ${privilege} ${table}`)
      }
      // The tables hold a cookie hash, a code hash and emails, as `user_tokens` does, which the
      // read-only role cannot read either (docs/07 §4.10). A database without the role (a
      // developer's) has nothing to check.
      if (!roles[0].readonly) continue
      for (const privilege of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
        assert.isFalse(
          await granted('dripnepal_readonly', table, privilege),
          `readonly ${privilege} ${table}`
        )
      }
    }
  })
})

// The nine files of this part, in order (database/migrations/).
const MIGRATIONS = [
  '1797394201531_create_chat_visitors',
  '1797394202031_create_chat_email_codes',
  '1797394202531_alter_conversations_guests',
  '1797394203031_validate_conversations_guest_constraints',
  '1797394203531_alter_conversation_messages_author',
  '1797394204031_validate_conversation_messages_author_check',
  '1797394204531_alter_platform_settings_value_check_guest_chats',
  '1797394205031_validate_platform_settings_value_check_guest_chats',
  '1797394205531_grant_chat_guest_tables',
]

// The files of chat part C4 (tests/functional/schema/chat_emails.spec.ts) that refer to these tables:
// `chat_visitor_openings` has a foreign key to `chat_visitors`, which `down()` of the file that
// creates it drops, so they go down before these files and up after them.
const LATER_MIGRATIONS = [
  '1797394206031_alter_conversations_waiting_emails',
  '1797394206531_validate_conversations_unproved_emails_check',
  '1797394207031_create_chat_visitor_openings',
  '1797394207531_create_shop_chat_emails',
  '1797394208031_grant_chat_email_tables',
]

const GUEST_TABLES = ['chat_visitors', 'chat_email_codes']
const CONVERSATION_GUEST_COLUMNS = [
  'guest_name',
  'guest_email',
  'started_visitor_id',
  'guest_age_confirmed_at',
  'guest_notice_version',
]
const GUEST_CONSTRAINTS = [
  'conversations_started_visitor_fkey',
  'conversations_guest_name_check',
  'conversations_guest_email_check',
  'conversations_customer_check',
  'conversation_messages_author_check',
]
const GUEST_INDEXES = [
  'chat_email_codes_live_key',
  'conversations_visitor_idx',
  'conversations_guest_email_idx',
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
  const names = async (sql: string, bindings: string[]) => {
    const { rows } = await client.rawQuery(sql, bindings)
    return (rows as { name: string }[]).map((row) => row.name)
  }
  const nullable = async (table: string, column: string) => {
    const { rows } = await client.rawQuery(
      `SELECT is_nullable FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = ? AND column_name = ?`,
      [table, column]
    )
    return rows[0].is_nullable === 'YES'
  }
  const setting = await client.rawQuery(
    `SELECT pg_get_constraintdef(oid) AS definition, convalidated FROM pg_constraint
      WHERE conname = 'platform_settings_value_check'`
  )
  return {
    tables: await names(
      `SELECT relname AS name FROM pg_class
        WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND relname IN (?, ?)
        ORDER BY 1`,
      GUEST_TABLES
    ),
    guestColumns: await names(
      `SELECT column_name AS name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'conversations'
          AND column_name IN (?, ?, ?, ?, ?) ORDER BY 1`,
      CONVERSATION_GUEST_COLUMNS
    ),
    accountNullable: await nullable('conversations', 'customer_user_id'),
    authorNullable: await nullable('conversation_messages', 'author_user_id'),
    constraints: await names(
      `SELECT conname AS name FROM pg_constraint WHERE conname IN (?, ?, ?, ?, ?) ORDER BY 1`,
      GUEST_CONSTRAINTS
    ),
    unvalidated: await names(
      `SELECT conname AS name FROM pg_constraint
        WHERE conname IN (?, ?, ?, ?, ?) AND NOT convalidated ORDER BY 1`,
      GUEST_CONSTRAINTS
    ),
    indexes: await names(
      `SELECT indexname AS name FROM pg_indexes WHERE indexname IN (?, ?, ?) ORDER BY 1`,
      GUEST_INDEXES
    ),
    settingListsGuestChats: (setting.rows[0].definition as string).includes(
      'guest_chats_per_network_hour'
    ),
    settingValidated: setting.rows[0].convalidated as boolean,
  }
}

// The shape of the database with this part's files applied, as `shape` reads it.
function assertGuestShape(assert: Assert, found: Awaited<ReturnType<typeof shape>>) {
  assert.deepEqual(found.tables, [...GUEST_TABLES].sort(), 'both tables exist')
  assert.sameMembers(found.guestColumns, CONVERSATION_GUEST_COLUMNS, 'the guest columns exist')
  assert.isTrue(found.accountNullable, 'the account is optional')
  assert.isTrue(found.authorNullable, 'the author is optional')
  assert.sameMembers(found.constraints, GUEST_CONSTRAINTS, 'the constraints exist')
  assert.deepEqual(found.unvalidated, [], 'every constraint is validated')
  assert.sameMembers(found.indexes, GUEST_INDEXES, 'the indexes exist')
  assert.isTrue(found.settingListsGuestChats, 'the settings CHECK lists the key')
  assert.isTrue(found.settingValidated, 'the settings CHECK is validated')
}

test.group('T-SHOP-122 migrations run down and up', () => {
  test('T-SHOP-122 the nine files run down and up again on an empty database', async ({
    assert,
  }) => {
    // As the migrator, in a transaction that is rolled back whatever happens: the tests run as
    // `dripnepal_app`, which may not alter tables, and nothing here may outlive the test.
    const migrator = await db.connection(MIGRATOR_CONNECTION).transaction()
    try {
      // "Empty": no guest data. A suite that commits (the concurrency suite) may have left some,
      // and `down()` of the author and account files refuses it, as their comments say.
      await migrator.rawQuery(`DELETE FROM conversation_messages WHERE author_user_id IS NULL`)
      await migrator.rawQuery(`DELETE FROM conversations WHERE customer_user_id IS NULL`)
      // `down()` of the settings file re-adds the CHECK list it replaced, which names no key that a
      // later file adds, so no setting may be left to fail it.
      await migrator.rawQuery(`DELETE FROM platform_settings`)

      const before = await shape(migrator)
      assertGuestShape(assert, before)

      for (const file of [...LATER_MIGRATIONS].reverse()) await run(migrator, file, 'down')
      for (const file of [...MIGRATIONS].reverse()) await run(migrator, file, 'down')
      const down = await shape(migrator)
      assert.deepEqual(down.tables, [], 'down drops both tables')
      assert.deepEqual(down.guestColumns, [], 'down drops the guest columns')
      assert.isFalse(down.accountNullable, 'down makes the account required again')
      assert.isFalse(down.authorNullable, 'down makes the author required again')
      assert.deepEqual(down.constraints, [], 'down drops the constraints')
      assert.deepEqual(down.indexes, [], 'down drops the indexes')
      assert.isFalse(down.settingListsGuestChats, 'down takes the key out of the settings CHECK')

      for (const file of MIGRATIONS) await run(migrator, file, 'up')
      for (const file of LATER_MIGRATIONS) await run(migrator, file, 'up')
      const up = await shape(migrator)
      assertGuestShape(assert, up)
      assert.deepEqual(up, before, 'up after down gives the shape it started with')
    } finally {
      await migrator.rollback()
    }
  })
})
