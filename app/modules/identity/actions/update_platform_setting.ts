import { recordAudit, withoutContacts } from '#modules/audit/actions/record_audit'
import type { BodyTotpCheck } from '#modules/identity/actions/body_totp_check'
import type { Actor } from '#modules/platform/actor'
import { raiseAlert } from '#modules/platform/alerts'
import {
  lockSetting,
  writeSetting,
  type ChangeableKey,
  type SettingValue,
  type SettingView,
} from '#modules/platform/setting_changes'
import { resetChatEnabledCache, resetCheckoutStatusCache } from '#modules/platform/settings'
import { withTx } from '#modules/platform/tx'

/*
 * `updatePlatformSetting` (docs/06 §13.6; 01 FR-ADM-010, FR-ADM-011; docs/04a
 * §15.1): one setting changed by a platform admin, with its audit row in the
 * same transaction. It lives in `identity`, beside the staff operations and the
 * code check it uses, because `platform`, which owns the table, imports no
 * other module (docs/09 §2.2, §2.3 rule 3).
 *
 * The same value again changes nothing: no audit row, no alert and no code
 * spent. `code` is given for a change that needs one (docs/07 §3.10) and is
 * spent only if the change commits. Any change of the kill switch pages the
 * team (docs/11 §9.7 `checkout_switch_changed`). This process forgets its
 * cached switches after the commit; the others see the change within 30
 * seconds (AC-FR-ADM-010-1 allows 60).
 */
export async function updatePlatformSetting(
  command: { key: ChangeableKey; value: SettingValue; reason: string },
  context: { actor: Actor; code: BodyTotpCheck | null }
): Promise<SettingView> {
  const { key, value } = command
  const { actor, code } = context
  return withTx(async (trx) => {
    const before = await lockSetting(trx, key, value)
    if (before?.value === value) return before
    await code?.verify(trx)
    const after = await writeSetting(trx, { key, value, updatedBy: actor.userId })
    await recordAudit(trx, {
      actorType: actor.type,
      actorUserId: actor.userId,
      actorRole: actor.role,
      requestId: actor.requestId,
      ipHash: actor.ipHash ?? null,
      action: 'platform_setting.update',
      subjectType: 'platform_setting',
      subjectId: key,
      changes: { before: audited(before?.value ?? null), after: audited(value) },
      reason: command.reason,
    })
    if (key === 'checkout_enabled') {
      raiseAlert(
        'checkout_switch_changed',
        { enabled: value === true, user_id: actor.userId, request_id: actor.requestId },
        trx
      )
    }
    trx.after('commit', () => {
      resetCheckoutStatusCache()
      resetChatEnabledCache()
    })
    return after
  })
}

/*
 * A setting is no personal data, but the message to customers may give a phone
 * number or an email address to write to, which `audit_logs` never holds
 * (docs/04a §15.3): they are masked in the row, as in a reason.
 */
function audited(value: unknown): SettingValue | null {
  if (typeof value === 'string') return withoutContacts(value)
  return typeof value === 'boolean' || typeof value === 'number' ? value : null
}
