import db from '@adonisjs/lucid/services/db'
import type { QueryClientContract, TransactionClientContract } from '@adonisjs/lucid/types/database'
import { DomainError } from '#exceptions/domain_error'
import type { ChangeableKey, SettingValue } from '#modules/platform/domain/settings'

export type { ChangeableKey, SettingValue }

/*
 * The settings as the admin pages list and change them (docs/04a §15.1; 01
 * FR-ADM-010, FR-ADM-011). The code that uses a setting reads it through
 * `settings.ts`. `identity`'s `updatePlatformSetting` owns the change: this
 * module imports no other, so it cannot write the audit row itself.
 */
export type SettingView = {
  key: string
  value: unknown
  updatedBy: string | null
  createdAt: Date
  updatedAt: Date
}

type Row = {
  key: string
  value: unknown
  updated_by: string | null
  created_at: Date
  updated_at: Date
}

const COLUMNS = ['key', 'value', 'updated_by', 'created_at', 'updated_at']

const view = (row: Row): SettingView => ({
  key: row.key,
  value: row.value,
  updatedBy: row.updated_by,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
})

// Every setting, or only `keys`, by key.
export async function listSettings(
  keys?: readonly string[],
  client: QueryClientContract = db.connection()
): Promise<SettingView[]> {
  const query = client.from('platform_settings').select(COLUMNS).orderBy('key')
  if (keys) query.whereIn('key', [...keys])
  const rows: Row[] = await query
  return rows.map(view)
}

// `ledger_hold_days` >= `return_window_days` (docs/04a §15.1 "Cross-key rule").
const HOLD_AND_WINDOW: readonly string[] = ['ledger_hold_days', 'return_window_days']

/*
 * Locks the setting for a change and answers it, or null for a key that is not
 * seeded. The hold and the return window are locked together, in key order, so
 * two admins who change one each are judged one after the other, and a change
 * that would leave the hold shorter than the window is 422.
 */
export async function lockSetting(
  trx: TransactionClientContract,
  key: ChangeableKey,
  value: SettingValue
): Promise<SettingView | null> {
  const paired = HOLD_AND_WINDOW.includes(key)
  const rows: Row[] = await trx
    .from('platform_settings')
    .whereIn('key', paired ? [...HOLD_AND_WINDOW] : [key])
    .orderBy('key')
    .select(COLUMNS)
    .forUpdate()
  if (paired) {
    const after = (name: string) =>
      Number(name === key ? value : rows.find((row) => row.key === name)?.value)
    if (after('ledger_hold_days') < after('return_window_days')) {
      throw new DomainError('VALIDATION_FAILED', {
        errors: [
          {
            field: 'value',
            code: 'hold_shorter_than_window',
            message: 'Vendor money must be held at least as long as customers may return an item.',
          },
        ],
      })
    }
  }
  const row = rows.find((candidate) => candidate.key === key)
  return row ? view(row) : null
}

// Inserts a key that is not seeded, so a lost row can be put back from the page, by two admins at once too.
export async function writeSetting(
  trx: TransactionClientContract,
  change: { key: ChangeableKey; value: SettingValue; updatedBy: string | null }
): Promise<SettingView> {
  const rows: Row[] = await trx
    .table('platform_settings')
    .insert({
      key: change.key,
      value: JSON.stringify(change.value),
      updated_by: change.updatedBy,
    })
    .onConflict('key')
    .merge(['value', 'updated_by'])
    .returning(COLUMNS)
  return view(rows[0])
}
