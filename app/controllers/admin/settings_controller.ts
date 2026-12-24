import type { HttpContext } from '@adonisjs/core/http'
import { DomainError } from '#exceptions/domain_error'
import { auditIpHash } from '#modules/audit/actions/record_audit'
import { bodyTotpCheck } from '#modules/identity/actions/body_totp_check'
import { updatePlatformSetting } from '#modules/identity/actions/update_platform_setting'
import {
  isChangeableKey,
  readSettingValue,
  settingChangeAsks,
} from '#modules/platform/domain/settings'
import { listSettings } from '#modules/platform/setting_changes'
import { settingJson } from '#transformers/platform_setting_transformer'
import { assertStepUp, staffActor } from '#controllers/support/http'
import { assertStepUpOrCode } from '#controllers/support/own_shop'
import { recordMfaVerified } from '#controllers/support/session'
import { assertKnownMembers } from '#validators/support/strict_keys'
import { UPDATE_SETTING_MEMBERS, updateSettingValidator } from '#validators/admin/settings'

/*
 * The platform settings (docs/06 §13.6; docs/04a §15.1; 01 FR-ADM-010), under
 * `platform.settings.manage`. Turning checkout on, and either change of
 * `single_operator_mode`, needs a `totp_code` in the body, which also covers a
 * session past the 15-minute step-up; a commission rate needs the step-up;
 * turning checkout off needs neither (docs/07 §3.10).
 */
export default class AdminSettingsController {
  // listPlatformSettings
  async index() {
    const settings = await listSettings()
    return { data: settings.map(settingJson) }
  }

  // updatePlatformSetting
  async update(ctx: HttpContext) {
    const key: unknown = ctx.params.key
    if (typeof key !== 'string' || !isChangeableKey(key)) throw new DomainError('NOT_FOUND')
    const body = ctx.request.body() as Record<string, unknown>
    // Before any 422, as every step-up operation answers (docs/06 §4.3).
    const asks = settingChangeAsks(key, body.value)
    if (asks === 'code') assertStepUpOrCode(ctx)
    if (asks === 'step_up') assertStepUp(ctx)

    assertKnownMembers(body, UPDATE_SETTING_MEMBERS)
    const input = await ctx.request.validateUsing(updateSettingValidator)
    // The body's own value, which `asks` was read from: `validateUsing` also takes the query string.
    const read = readSettingValue(key, body.value)
    if (!read.ok) {
      throw new DomainError('VALIDATION_FAILED', {
        errors: [{ field: 'value', code: read.code, message: read.message }],
      })
    }

    const command = { key, value: read.value, reason: input.reason }
    const actor = staffActor(ctx)
    if (asks !== 'code') {
      return { data: settingJson(await updatePlatformSetting(command, { actor, code: null })) }
    }
    const ip = ctx.request.ip()
    const code = bodyTotpCheck(ctx.staff.userId, input.totp_code ?? undefined, {
      ip,
      requestId: ctx.request.id() ?? null,
      ipHash: auditIpHash(ip),
    })
    const setting = await code.run(() => updatePlatformSetting(command, { actor, code }))
    if (code.verified) recordMfaVerified(ctx, ctx.staff.userId)
    return { data: settingJson(setting) }
  }
}
