import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { chatRetentionMonths } from '#modules/platform/settings'
import { MIGRATOR_CONNECTION } from '#tests/support/database'
import { captureLogs } from '#tests/support/logs'
import {
  accepted,
  insertConversation,
  insertGuestConversation,
  insertShop,
  refused,
} from '#tests/support/schema_rows'

/*
 * T-SHOP-125 (docs/04a §14.4, §15.1; chat part C6): `conversations.held_at`, the partial index
 * `conversations_purge_idx` and the setting `chat_retention_months`.
 *
 * Rows are inserted directly, as the runtime would, and each test is rolled back. The tests that
 * change the tables run as the migrator, in a transaction they roll back.
 */

const KEY = 'chat_retention_months'

type Querying = Pick<TransactionClientContract, 'rawQuery'>

// The column, as `column: type, null or not null, default`; empty without it.
async function columnLines(client: Querying) {
  const { rows } = await client.rawQuery(
    `SELECT column_name || ': ' || data_type || ', ' ||
            CASE is_nullable WHEN 'YES' THEN 'null' ELSE 'not null' END ||
            ', default ' || COALESCE(column_default, 'none') AS line
       FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'conversations'
        AND column_name = 'held_at'`
  )
  return (rows as { line: string }[]).map((row) => row.line)
}

const COLUMNS = ['held_at: timestamp with time zone, null, default none']

test.group('T-SHOP-125 the hold and the index of the deletion of old chats', () => {
  test('T-SHOP-125 a conversation inserted as the previous release inserts it is not held, for an account and for a guest', async ({
    assert,
  }) => {
    const shopId = await insertShop()
    // Neither helper names the column.
    const account = await insertConversation(shopId)
    const guest = await insertGuestConversation(shopId)

    for (const id of [account.id, guest.id]) {
      const row = await db.from('conversations').where('id', id).firstOrFail()
      assert.isNull(row.held_at)
    }
  })

  test('T-SHOP-125 held_at has the type, null and default of docs/04a §14.4', async ({
    assert,
  }) => {
    assert.deepEqual(await columnLines(db), COLUMNS)
  })

  test('T-SHOP-125 conversations_purge_idx is valid, on last_message_at, without the held ones', async ({
    assert,
  }) => {
    const { rows } = await db.rawQuery(
      `SELECT pg_indexes.indexdef, pg_index.indisvalid
         FROM pg_indexes
         JOIN pg_index ON pg_index.indexrelid =
              (quote_ident(pg_indexes.schemaname) || '.' || quote_ident(pg_indexes.indexname))::regclass
        WHERE pg_indexes.indexname = 'conversations_purge_idx'`
    )
    assert.lengthOf(rows, 1, 'the index exists')
    assert.isTrue(rows[0].indisvalid, 'a failed CONCURRENTLY build leaves an INVALID index')
    assert.equal(
      (rows[0].indexdef as string).replace(/\s+/g, ' '),
      'CREATE INDEX conversations_purge_idx ON public.conversations USING btree (last_message_at) WHERE (held_at IS NULL)'
    )
  })
})

function setMonths(value: unknown) {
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
  test('T-SHOP-125 the key is seeded with 12, the default', async ({ assert }) => {
    const row = await db.from('platform_settings').where('key', KEY).firstOrFail()
    assert.strictEqual(row.value, 12)
  })

  test('T-SHOP-125 platform_settings_value_check accepts 6 and 60 and refuses 5, 61, a fraction, a string and null', async ({
    assert,
  }) => {
    for (const value of [6, 60]) {
      await accepted(assert, setMonths(value), `the value ${value}`)
    }
    for (const value of [5, 61, 12.5, '12', null]) {
      await refused(
        assert,
        setMonths(value),
        { code: '23514', constraint: 'platform_settings_value_check' },
        `the value ${JSON.stringify(value)}`
      )
    }
  })

  test('T-SHOP-125 chatRetentionMonths answers the stored value', async ({ assert }) => {
    for (const value of [6, 42, 60]) {
      assert.strictEqual(await afterWrite(setMonths(value), chatRetentionMonths), value)
    }
  })

  test('T-SHOP-125 chatRetentionMonths answers no number without a row, for one outside 6 to 60 and for a value of another kind, and warns without the value', async ({
    assert,
  }) => {
    // Only without the CHECK can the table hold such a value, so it is dropped here, as the
    // migrator, in a transaction that is rolled back.
    const migrator = await db.connection(MIGRATOR_CONNECTION).transaction()
    try {
      await migrator.rawQuery(
        `ALTER TABLE platform_settings DROP CONSTRAINT platform_settings_value_check`
      )
      const cases: [unknown, string][] = [
        [1, 'out_of_range'],
        [5, 'out_of_range'],
        [61, 'out_of_range'],
        [987654, 'out_of_range'],
        [12.5, 'not_a_whole_number'],
        ['24', 'not_a_number'],
        [undefined, 'missing'],
      ]
      for (const [stored, problem] of cases) {
        // The last case: the row itself is gone.
        if (stored === undefined)
          await migrator.from('platform_settings').where('key', KEY).delete()
        else await setMonths(stored)(migrator)
        let months: number | null = 0
        const lines = await captureLogs(async () => {
          months = await chatRetentionMonths(migrator)
        })
        assert.isNull(months, `the value ${JSON.stringify(stored)}`)
        const warned = lines.filter((line) => line.level === 'warn')
        assert.lengthOf(warned, 1)
        // The whole of the line's fields, so the stored value is in none of them.
        assert.deepEqual(warned[0].fields, {
          event: 'platform.setting_malformed',
          key: KEY,
          problem,
        })
      }
    } finally {
      await migrator.rollback()
    }
  })
})

// The files of this part, in order (database/migrations/), but the one of the index:
// `CREATE INDEX CONCURRENTLY` cannot run inside the transaction that this test rolls back. The
// test database is built with it, and its own test is above.
const MIGRATIONS = [
  '1797394215031_alter_conversations_held_at',
  '1797394216031_alter_platform_settings_value_check_chat_retention',
  '1797394216531_validate_platform_settings_value_check_chat_retention',
]

// Runs one file's `up()` or `down()` on `client`, as the migration runner does (a schema class is
// built with the client of its transaction and runs once).
async function run(client: TransactionClientContract, file: string, direction: 'up' | 'down') {
  const { default: Schema } = await import(`#database/migrations/${file}`)
  const migration = new Schema(client, file, false)
  await (direction === 'up' ? migration.execUp() : migration.execDown())
}

// What the catalogue says about the column and the settings CHECK, read on `client`.
async function shape(client: TransactionClientContract) {
  const { rows } = await client.rawQuery(
    `SELECT convalidated, pg_get_constraintdef(oid) AS definition FROM pg_constraint
      WHERE conname = 'platform_settings_value_check'`
  )
  const definition = rows[0].definition as string
  return {
    columns: await columnLines(client),
    checkValidated: rows[0].convalidated as boolean,
    listsRetention: definition.includes(KEY),
    listsChatCodes: definition.includes('chat_codes_per_network_hour'),
  }
}

const SHAPE_AFTER_UP = {
  columns: COLUMNS,
  checkValidated: true,
  listsRetention: true,
  listsChatCodes: true,
}

test.group('T-SHOP-125 migrations of the hold and the retention setting run down and up', () => {
  test('T-SHOP-125 the three files run down and up again', async ({ assert }) => {
    // As the migrator, in a transaction that is rolled back whatever happens: the tests run as
    // `dripnepal_app`, which may not alter tables, and nothing here may outlive the test.
    const migrator = await db.connection(MIGRATOR_CONNECTION).transaction()
    try {
      const settingRows = () => migrator.from('platform_settings').where('key', KEY)
      assert.deepEqual(await shape(migrator), SHAPE_AFTER_UP)
      assert.lengthOf(await settingRows(), 1, 'the seeded row is there for down() to delete')
      // `down()` of the settings file re-adds the CHECK list it replaced, which names no key that a
      // later file adds, so no other setting may be left to fail it.
      await migrator.from('platform_settings').whereNot('key', KEY).delete()

      for (const file of [...MIGRATIONS].reverse()) await run(migrator, file, 'down')
      assert.deepEqual(await shape(migrator), {
        columns: [],
        checkValidated: true,
        listsRetention: false,
        listsChatCodes: true,
      })
      assert.lengthOf(await settingRows(), 0, 'down deletes the key')

      for (const file of MIGRATIONS) {
        await run(migrator, file, 'up')
        if (file.includes('_alter_platform_settings_')) {
          const added = await shape(migrator)
          assert.isFalse(
            added.checkValidated,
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
