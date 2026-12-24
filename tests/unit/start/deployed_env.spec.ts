import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from '@japa/runner'
import { envSchema } from '#start/env_schema'
import { environmentPolicyViolations, type EnvPolicyValues } from '#start/env_policy'

/*
 * T-OPS-034 (docs/11 §5.7): what an operator is told to set is what boot asks for. Every process of
 * a deployment boots the whole schema and policy, so a variable missing from the table of §5.7, or
 * marked "unset" for the process that needs it, stops that process on the first deploy. The policy
 * names the variables it misses itself, so a new rule is covered without a line here.
 */
type Row = { names: string[]; web: string; worker: string; release: string }

const read = (path: string) => readFile(join(process.cwd(), path), 'utf8')

// The table of §5.7 whose header names the env files.
async function documentedRows(): Promise<Row[]> {
  const text = await read('docs/11-deployment-and-operations.md')
  const table = text.slice(text.indexOf('### 5.7 '), text.indexOf('### 5.8 '))
  const lines = table.split('\n').filter((line) => line.startsWith('|'))
  const head = lines.findIndex((line) => line.includes('`web.env`'))
  return lines.slice(head + 2).map((line) => {
    const [names, web, worker, release] = line.split('|').slice(1)
    return {
      names: [...names.matchAll(/`([A-Z0-9_*]+)`/g)].map(([, name]) => name),
      web,
      worker,
      release,
    }
  })
}

const rowOf = (rows: Row[], variable: string) =>
  rows.find(({ names }) =>
    names.some((name) =>
      name.endsWith('*') ? variable.startsWith(name.slice(0, -1)) : name === variable
    )
  )

const isSet = (cell: string) => !/^\s*(unset|—)/.test(cell)

const refusesNothing = (name: string) => {
  try {
    const validate = envSchema[name as keyof typeof envSchema] as (
      key: string,
      value?: string
    ) => unknown
    validate(name, undefined)
    return false
  } catch {
    return true
  }
}

// What the schema asks of every process, and the policy of a production one with nothing optional set.
function neededInProduction(): string[] {
  const nothingOptional: EnvPolicyValues = {
    NODE_ENV: 'production',
    APP_ENV: 'production',
    LOG_LEVEL: 'info',
    APP_URL: 'https://dripnepal.com',
    SESSION_DRIVER: 'database',
    DB_DATABASE: 'dripnepal_production',
    DB_SSL: true,
    DATA_ENCRYPTION_KEY_IDS: ['k1'],
    DATA_ENCRYPTION_ACTIVE_KEY_ID: 'k1',
    KEYS: {},
  }
  const asked = environmentPolicyViolations(nothingOptional).join('\n')
  const named = Object.keys(envSchema).filter(
    (name) =>
      new RegExp(`\\b${name}\\b`).test(asked) || (name.startsWith('S3_') && asked.includes('S3_*'))
  )
  return [...new Set([...Object.keys(envSchema).filter(refusesNothing), ...named])]
}

// Set by the image build (docs/11 §4.2), and for tests only (docs/09 §6.1).
const NEVER_IN_A_FILE = ['APP_RELEASE', 'DB_MIGRATOR_USER', 'DB_MIGRATOR_PASSWORD']

test.group('T-OPS-034 the variables of a deployment', () => {
  test('every variable that boot needs in production is set in all three env files of the table', async ({
    assert,
  }) => {
    const rows = await documentedRows()
    const needed = neededInProduction().filter((name) => !NEVER_IN_A_FILE.includes(name))
    // The policy was read, not only the schema.
    assert.includeMembers(needed, [
      'APP_KEY',
      'DRIVE_DISK',
      'TRUSTED_PROXY_CIDRS',
      'S3_ENDPOINT',
      'COURIER_CALLBACK_KEYS',
    ])
    const missing = needed.flatMap((name) => {
      const row = rowOf(rows, name)
      if (!row) return [`${name}: no row`]
      return (['web', 'worker', 'release'] as const)
        .filter((file) => !isSet(row[file]))
        .map((file) => `${name}: unset in ${file}.env`)
    })
    assert.deepEqual(missing, [])
  })

  test('the table names every other variable of the schema, and nothing else', async ({
    assert,
  }) => {
    const rows = await documentedRows()
    const schema = Object.keys(envSchema)
    assert.deepEqual(
      schema.filter((name) => !NEVER_IN_A_FILE.includes(name) && !rowOf(rows, name)),
      []
    )
    // Planned with its feature: the payment gateway (docs/09 §6.1).
    const unknown = rows
      .flatMap(({ names }) => names)
      .filter((name) => !name.endsWith('*') && !schema.includes(name))
    assert.deepEqual(
      unknown.filter((name) => !['PAYMENT_PROVIDER', 'VIPS_BLOCK_UNTRUSTED'].includes(name)),
      []
    )
  })

  test('.env.production.example has every variable of the schema, set or commented out', async ({
    assert,
  }) => {
    const text = await read('.env.production.example')
    const named = new Set(
      [...text.matchAll(/^(?:# )?([A-Z][A-Z0-9_]*)=/gm)].map(([, name]) => name)
    )
    // The compose file sets the database's address; test numbers are refused in production.
    const elsewhere = [...NEVER_IN_A_FILE, 'DB_HOST', 'DB_PORT', 'SMS_TEST_NUMBERS']
    assert.deepEqual(
      Object.keys(envSchema).filter((name) => !elsewhere.includes(name) && !named.has(name)),
      []
    )
  })
})
