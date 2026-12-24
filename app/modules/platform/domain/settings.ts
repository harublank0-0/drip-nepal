/*
 * Every key of `platform_settings` with the values it takes (docs/04a §15.1):
 * the TypeScript half of `platform_settings_value_check`, which T-ADM-102
 * compares with it. A key the code does not know is refused by both, so a new
 * setting changes this list and the CHECK in one release.
 */
export type SettingRule =
  | { kind: 'switch' }
  | { kind: 'number'; min: number; max: number }
  // Code points after NFC, as `char_length` counts them (docs/04 §2.8).
  | { kind: 'text'; max: number }
  // The legal details of `platform_legal_disclosures`, an object with a shape of its own.
  | { kind: 'disclosures' }

export const SETTINGS = {
  checkout_enabled: { kind: 'switch' },
  maintenance_banner: { kind: 'text', max: 280 },
  default_commission_rate_bp: { kind: 'number', min: 0, max: 5000 },
  cod_max_order_value_minor: { kind: 'number', min: 100_000, max: 2_500_000 },
  cod_max_open_orders_per_customer: { kind: 'number', min: 1, max: 5 },
  guest_orders_per_network_hour: { kind: 'number', min: 1, max: 50 },
  guest_chats_per_network_hour: { kind: 'number', min: 1, max: 50 },
  chat_codes_per_network_hour: { kind: 'number', min: 1, max: 100 },
  chat_retention_months: { kind: 'number', min: 6, max: 60 },
  cod_max_refusals: { kind: 'number', min: 1, max: 10 },
  cod_refusal_window_days: { kind: 'number', min: 30, max: 365 },
  vendor_acceptance_sla_hours: { kind: 'number', min: 12, max: 120 },
  return_window_days: { kind: 'number', min: 7, max: 30 },
  ledger_hold_days: { kind: 'number', min: 7, max: 60 },
  reservation_ttl_minutes: { kind: 'number', min: 10, max: 60 },
  max_shops_per_owner: { kind: 'number', min: 1, max: 10 },
  platform_account_cod_enabled: { kind: 'switch' },
  single_operator_mode: { kind: 'switch' },
  chat_enabled: { kind: 'switch' },
  order_sms_enabled: { kind: 'switch' },
  order_sms_per_day: { kind: 'number', min: 1, max: 5000 },
  platform_legal_disclosures: { kind: 'disclosures' },
} as const satisfies Record<string, SettingRule>

export type SettingKey = keyof typeof SETTINGS

/*
 * The keys `updatePlatformSetting` changes. The legal details join with the
 * `/legal` page (FR-ADM-011), whose pull request brings their form and says
 * what the audit row keeps of a contact's name and phone.
 */
export type ChangeableKey = Exclude<SettingKey, 'platform_legal_disclosures'>

export const isChangeableKey = (key: string): key is ChangeableKey =>
  Object.hasOwn(SETTINGS, key) && SETTINGS[key as SettingKey].kind !== 'disclosures'

export type SettingValue = boolean | number | string

export type ReadValue =
  | { ok: true; value: SettingValue }
  | { ok: false; code: string; message: string }

const refused = (code: string, message: string): ReadValue => ({ ok: false, code, message })

/*
 * A sent value as the key stores it, or why it is refused. The kinds are
 * strict (`"true"` and `1` are no switch): a form sends JSON. A text is
 * trimmed and normalised, and null clears it, because the body parser turns an
 * empty string into null.
 */
export function readSettingValue(key: ChangeableKey, raw: unknown): ReadValue {
  const rule = SETTINGS[key]
  if (raw === undefined) return refused('required', 'This field is required.')
  switch (rule.kind) {
    case 'switch':
      return typeof raw === 'boolean'
        ? { ok: true, value: raw }
        : refused('boolean', 'Send true or false.')
    case 'number':
      if (typeof raw !== 'number' || !Number.isSafeInteger(raw)) {
        return refused('number', 'Enter a whole number.')
      }
      if (raw < rule.min) return refused('min', `Enter ${rule.min} or more.`)
      if (raw > rule.max) return refused('max', `Enter ${rule.max} or less.`)
      return { ok: true, value: raw }
    case 'text': {
      if (raw !== null && typeof raw !== 'string') return refused('string', 'Enter a text.')
      const value = (raw ?? '').trim().normalize('NFC')
      return [...value].length > rule.max
        ? refused('max_length', `Enter at most ${rule.max} characters.`)
        : { ok: true, value }
    }
  }
}

/*
 * What a change asks of the staff member beside the 12-hour MFA of every admin
 * request (docs/07 §3.10): `code` is a `totp_code` in the body, `step_up` MFA
 * within 15 minutes. Turning checkout off asks for neither, so an incident is
 * never slowed down.
 */
export function settingChangeAsks(key: ChangeableKey, value: unknown): 'code' | 'step_up' | null {
  if (key === 'single_operator_mode') return 'code'
  if (key === 'checkout_enabled') return value === true ? 'code' : null
  return key === 'default_commission_rate_bp' ? 'step_up' : null
}
