import type { SettingView } from '#modules/platform/setting_changes'

/*
 * One platform setting as the admin API answers it (docs/06 §13.6; `Setting`
 * in openapi.yaml). `updated_by` is a staff member's ID, or null for a seeded
 * value and one changed from the host (docs/11 §10.9).
 */
export function settingJson(setting: SettingView) {
  return {
    key: setting.key,
    value: setting.value,
    updated_by: setting.updatedBy,
    updated_at: new Date(setting.updatedAt).toISOString(),
  }
}

/*
 * The switches of `/admin/settings` (docs/08 §3.1 "Settings"). Each reads as
 * the code that obeys it does: checkout is off only when the stored value is
 * exactly `false`, chat and the order texts are on only when it is exactly
 * `true`. `changed_at` is null for a switch nobody has changed.
 */
export const SETTINGS_PAGE_KEYS = [
  'checkout_enabled',
  'maintenance_banner',
  'chat_enabled',
  'order_sms_enabled',
] as const

export function settingsPageJson(settings: SettingView[]) {
  const of = (key: (typeof SETTINGS_PAGE_KEYS)[number]) => settings.find((row) => row.key === key)
  const changedAt = (key: (typeof SETTINGS_PAGE_KEYS)[number]) => {
    const row = of(key)
    if (!row) return null
    const at = new Date(row.updatedAt)
    const asSeeded = !row.updatedBy && at.getTime() === new Date(row.createdAt).getTime()
    return asSeeded ? null : at.toISOString()
  }
  const banner = of('maintenance_banner')?.value
  return {
    checkout: {
      enabled: of('checkout_enabled')?.value !== false,
      changed_at: changedAt('checkout_enabled'),
      banner: typeof banner === 'string' ? banner : '',
    },
    chat: { enabled: of('chat_enabled')?.value === true, changed_at: changedAt('chat_enabled') },
    order_sms: {
      enabled: of('order_sms_enabled')?.value === true,
      changed_at: changedAt('order_sms_enabled'),
    },
  }
}
