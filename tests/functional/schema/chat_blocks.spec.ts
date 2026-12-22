import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { RATE_LIMITS } from '#modules/platform/rate_limits'
import { CHAT_CODES_DEFAULT, chatCodesPerNetworkHour } from '#modules/platform/settings'
import { MIGRATOR_CONNECTION } from '#tests/support/database'
import {
  accepted,
  conversationValues,
  guestConversationValues,
  insertConversation,
  insertGuestConversation,
  insertShop,
  insertUser,
  refused,
  type Row,
} from '#tests/support/schema_rows'

/*
 * T-SHOP-125 (docs/04a §14.4, §15.1; chat part C6): the four columns of a block and of "Mark as
 * unread" on `conversations`, all nullable or with a constant default, so the previous release
 * goes on inserting conversations; `conversations_shop_block_check`; and the setting
 * `chat_codes_per_network_hour`.
 *
 * Rows are inserted directly, as the runtime would, and each test is rolled back. Every expected
 * refusal runs in its own savepoint and asserts the SQLSTATE and the constraint name; valid rows
 * are accepted first, so each refusal is about the one thing it breaks. The last test runs the
 * four migrations of this part down and up again as the migrator, in a transaction it rolls back.
 */

const KEY = 'chat_codes_per_network_hour'
const BLOCK_CHECK = { code: '23514', constraint: 'conversations_shop_block_check' }

type Querying = Pick<TransactionClientContract, 'rawQuery'>

// The four columns of this part, as `column: type, null or not null, default`.
async function columnLines(client: Querying) {
  const { rows } = await client.rawQuery(
    `SELECT column_name || ': ' || data_type || ', ' ||
            CASE is_nullable WHEN 'YES' THEN 'null' ELSE 'not null' END ||
            ', default ' || COALESCE(column_default, 'none') AS line
       FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'conversations'
        AND column_name IN ('shop_blocked_at', 'shop_block_follows_customer',
                            'customer_blocked_at', 'shop_marked_unread_at')`
  )
  return (rows as { line: string }[]).map((row) => row.line).sort()
}

const COLUMNS = [
  'customer_blocked_at: timestamp with time zone, null, default none',
  'shop_block_follows_customer: boolean, not null, default false',
  'shop_blocked_at: timestamp with time zone, null, default none',
  'shop_marked_unread_at: timestamp with time zone, null, default none',
]

test.group('T-SHOP-125 the columns of a block and of "unread"', () => {
  test('T-SHOP-125 a conversation inserted as the previous release inserts it gets three nulls and false, for an account and for a guest', async ({
    assert,
  }) => {
    const shopId = await insertShop()
    // Neither helper names a column of this part.
    const account = await insertConversation(shopId)
    const guest = await insertGuestConversation(shopId)

    for (const id of [account.id, guest.id]) {
      const row = await db.from('conversations').where('id', id).firstOrFail()
      assert.isNull(row.shop_blocked_at)
      assert.isFalse(row.shop_block_follows_customer)
      assert.isNull(row.customer_blocked_at)
      assert.isNull(row.shop_marked_unread_at)
    }
  })

  test('T-SHOP-125 the four columns have the types, nulls and defaults of docs/04a §14.4', async ({
    assert,
  }) => {
    assert.deepEqual(await columnLines(db), COLUMNS)
  })

  test('T-SHOP-125 a shop’s block that follows the customer needs its time, on insert (23514)', async ({
    assert,
  }) => {
    const shopId = await insertShop()
    const userId = await insertUser()
    const rows = [
      {
        side: 'account',
        values: (more: Row) => conversationValues(shopId, userId, more),
      },
      { side: 'guest', values: (more: Row) => guestConversationValues(shopId, more) },
    ]
    for (const { side, values } of rows) {
      const insert = (more: Row) => (trx: TransactionClientContract) =>
        trx.table('conversations').insert(values(more))
      await accepted(
        assert,
        insert({ shop_blocked_at: db.raw('now()'), shop_block_follows_customer: true }),
        `${side}: a block that follows`
      )
      await accepted(
        assert,
        insert({ shop_blocked_at: db.raw('now()') }),
        `${side}: a block that does not follow`
      )
      await accepted(
        assert,
        insert({ customer_blocked_at: db.raw('now()'), shop_marked_unread_at: db.raw('now()') }),
        `${side}: the customer’s block and the mark are no term of the check`
      )
      await refused(
        assert,
        insert({ shop_block_follows_customer: true }),
        BLOCK_CHECK,
        `${side}: follows without a block`
      )
      await refused(
        assert,
        insert({ shop_block_follows_customer: true, customer_blocked_at: db.raw('now()') }),
        BLOCK_CHECK,
        `${side}: the customer’s block is not the shop’s`
      )
    }
  })

  test('T-SHOP-125 the check holds on update: following without a block, and lifting a block that still follows (23514)', async ({
    assert,
  }) => {
    const shopId = await insertShop()
    const open = await insertConversation(shopId)
    const blocked = await insertConversation(shopId, {
      shop_blocked_at: db.raw('now()'),
      shop_block_follows_customer: true,
    })
    const update = (id: string, values: Row) => (trx: TransactionClientContract) =>
      trx.from('conversations').where('id', id).update(values)

    await refused(
      assert,
      update(open.id, { shop_block_follows_customer: true }),
      BLOCK_CHECK,
      'follows set on an unblocked conversation'
    )
    await refused(
      assert,
      update(blocked.id, { shop_blocked_at: null }),
      BLOCK_CHECK,
      'the time cleared alone'
    )
    await accepted(
      assert,
      update(blocked.id, { shop_blocked_at: null, shop_block_follows_customer: false }),
      'both cleared'
    )
  })

  test('T-SHOP-125 the check is validated, so it holds for the rows that existed before it', async ({
    assert,
  }) => {
    const row = await db
      .from('pg_constraint')
      .where('conname', 'conversations_shop_block_check')
      .select('convalidated')
      .first()
    assert.isNotNull(row, 'the constraint exists')
    assert.isTrue(row!.convalidated, 'left NOT VALID: its validate file did not run')
  })
})

function setCodes(value: unknown) {
  return (trx: TransactionClientContract) =>
    trx.rawQuery(`UPDATE platform_settings SET value = ?::jsonb WHERE key = ?`, [
      JSON.stringify(value),
      KEY,
    ])
}

// Runs `read` on a transaction in which `write` has been made, and rolls it back.
async function afterWrite<T>(
  write: (trx: TransactionClientContract) => Promise<unknown>,
  read: (trx: TransactionClientContract) => Promise<T>
): Promise<T> {
  const trx = await db.transaction()
  try {
    await write(trx)
    return await read(trx)
  } finally {
    await trx.rollback()
  }
}

test.group(`T-SHOP-125 ${KEY}`, () => {
  test('T-SHOP-125 the key is seeded with 10, the default', async ({ assert }) => {
    const row = await db.from('platform_settings').where('key', KEY).firstOrFail()
    assert.strictEqual(row.value, 10)
    assert.strictEqual(CHAT_CODES_DEFAULT, 10)
    // The limiter's own figure, which the setting replaces on every call, says the same.
    assert.strictEqual(RATE_LIMITS.chat_code_ip.requests, CHAT_CODES_DEFAULT)
  })

  test('T-SHOP-125 platform_settings_value_check accepts 1 and 100 and refuses 0, 101, a string and a fraction', async ({
    assert,
  }) => {
    for (const value of [1, 100]) {
      await accepted(assert, setCodes(value), `the value ${value}`)
    }
    for (const value of [0, 101, '10', 10.5]) {
      await refused(
        assert,
        setCodes(value),
        { code: '23514', constraint: 'platform_settings_value_check' },
        `the value ${JSON.stringify(value)}`
      )
    }
  })

  test('T-SHOP-125 chatCodesPerNetworkHour answers the stored value, and 10 without a row', async ({
    assert,
  }) => {
    assert.strictEqual(await afterWrite(setCodes(42), chatCodesPerNetworkHour), 42)
    const withoutRow = await afterWrite(
      (trx) => trx.from('platform_settings').where('key', KEY).delete(),
      chatCodesPerNetworkHour
    )
    assert.strictEqual(withoutRow, 10)
  })
})

// The four files of this part, in order (database/migrations/).
const MIGRATIONS = [
  '1797394213031_alter_conversations_blocks',
  '1797394213531_validate_conversations_blocks',
  '1797394214031_alter_platform_settings_value_check_chat_codes',
  '1797394214531_validate_platform_settings_value_check_chat_codes',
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
  const { rows } = await client.rawQuery(
    `SELECT conname AS name, convalidated, pg_get_constraintdef(oid) AS definition
       FROM pg_constraint
      WHERE conname IN ('conversations_shop_block_check', 'platform_settings_value_check')
      ORDER BY conname`
  )
  const found = rows as { name: string; convalidated: boolean; definition: string }[]
  const setting = found.find((row) => row.name === 'platform_settings_value_check')!
  return {
    columns: await columnLines(client),
    constraints: found.map((row) => `${row.name} ${row.convalidated ? 'valid' : 'not valid'}`),
    listsChatCodes: setting.definition.includes(KEY),
    listsGuestChats: setting.definition.includes('guest_chats_per_network_hour'),
  }
}

const SHAPE_AFTER_UP = {
  columns: COLUMNS,
  constraints: ['conversations_shop_block_check valid', 'platform_settings_value_check valid'],
  listsChatCodes: true,
  listsGuestChats: true,
}

test.group('T-SHOP-125 migrations run down and up', () => {
  test('T-SHOP-125 the four files run down and up again', async ({ assert }) => {
    // As the migrator, in a transaction that is rolled back whatever happens: the tests run as
    // `dripnepal_app`, which may not alter tables, and nothing here may outlive the test.
    const migrator = await db.connection(MIGRATOR_CONNECTION).transaction()
    try {
      const settingRows = () => migrator.from('platform_settings').where('key', KEY)
      assert.deepEqual(await shape(migrator), SHAPE_AFTER_UP)
      assert.lengthOf(await settingRows(), 1, 'the seeded row is there for down() to delete')
      // `down()` of the settings file re-adds the CHECK list it replaced, which names no key that a
      // later file adds, so the row of such a key may not be left to fail it.
      await migrator.from('platform_settings').where('key', 'chat_retention_months').delete()

      for (const file of [...MIGRATIONS].reverse()) await run(migrator, file, 'down')
      assert.deepEqual(await shape(migrator), {
        columns: [],
        constraints: ['platform_settings_value_check valid'],
        listsChatCodes: false,
        listsGuestChats: true,
      })
      assert.lengthOf(await settingRows(), 0, 'down deletes the key')

      for (const file of MIGRATIONS) {
        await run(migrator, file, 'up')
        if (file.includes('_alter_')) {
          const added = await shape(migrator)
          assert.include(
            added.constraints,
            file.endsWith('_alter_conversations_blocks')
              ? 'conversations_shop_block_check not valid'
              : 'platform_settings_value_check not valid',
            `${file} adds its check NOT VALID, and the next file validates it`
          )
        }
      }
      assert.deepEqual(await shape(migrator), SHAPE_AFTER_UP)
    } finally {
      await migrator.rollback()
    }
  })
})
