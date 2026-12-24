import vine from '@vinejs/vine'
import { SETTING_LIMITS } from '#shared/constants/limits'
import { TOTP_CODE_PATTERN } from '#shared/constants/auth'

/*
 * `updatePlatformSetting` (docs/06 §13.6). What `value` may be depends on the
 * key in the path, so the registry checks it (`readSettingValue`). `totp_code`
 * is optional here: which change needs it is the key's rule
 * (`settingChangeAsks`).
 */
export const UPDATE_SETTING_MEMBERS = ['value', 'reason', 'totp_code'] as const
export const updateSettingValidator = vine.create({
  // Any JSON, or none: the key's rule answers for both.
  value: vine.any().nullable().optional(),
  reason: vine
    .string()
    .trim()
    .minLength(SETTING_LIMITS.reason.min)
    .maxLength(SETTING_LIMITS.reason.max),
  totp_code: vine.string().trim().regex(TOTP_CODE_PATTERN).optional(),
})
