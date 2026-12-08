import { recordAudit } from '#modules/audit/actions/record_audit'
import { issueUserToken } from '#modules/identity/actions/issue_user_token'
import { maskEmail } from '#modules/identity/domain/mask_email'
import { raiseAlert } from '#modules/platform/alerts'
import { withTx } from '#modules/platform/tx'

/*
 * `ResetStaffMfa`, the identity entry action behind
 * `node ace platform:create-admin --recover` (docs/09 §9.1, docs/11 §14.6,
 * AC-FR-IAM-007-5; a CLI action, not an HTTP operation): the reset of a staff
 * member's two-step sign-in, run on the host after the person's identity is
 * confirmed. In one transaction:
 *
 * 1. the account's id is read by e-mail without a lock, then the unrevoked
 *    `platform_staff` row is locked `FOR UPDATE` and only then the `users` row
 *    `FOR NO KEY UPDATE` (the lock order of docs/04a §5.4, the same as
 *    `requestAccountDeletion`'s: a reverse order could deadlock with it). No
 *    such account, a missing or a revoked staff row is one refusal, so an
 *    address that is not a staff member's gets no further answer; an account
 *    that is staff but neither `active` nor `pending_verification` (suspended
 *    or deactivated) is refused with its status, for the operator. The
 *    bootstrap rule "no active platform_admin" does not apply: this is the only
 *    reset path in R1, for any staff member and any number of admins;
 * 2. the three MFA columns are cleared and `security_stamp` rotates, which ends
 *    the person's sessions (docs/07 §3.3). The password is never touched;
 * 3. a fresh single-use `mfa_enrollment` token is issued, which replaces a live
 *    one, and queued by e-mail. A staff account still `pending_verification`
 *    (an admin invited before login existed, whose 60-minute password link has
 *    expired) also gets a fresh `password_reset` token, the invitation again.
 *    That is safe: a staff row exists only through `platform:create-admin`'s
 *    invitation or `setPlatformStaffRole`, which needs an active account, so a
 *    pending staff account was made by the operator, never by someone who
 *    registered the address first (the reason `platform:create-admin` refuses
 *    to grant a role to a pending account);
 * 4. one `platform_staff.mfa_reset` audit row by the system with the reason
 *    and the columns by name, never the e-mail or a token;
 * 5. after the commit, the `staff_privilege_change` alert (docs/11 §9.7).
 *
 * Verified by T-OPS-019.
 */

export type ResetStaffMfaInput = {
  // Normalised by the shared account email rule.
  email: string
  // Why, for the audit row (validated: 10 to 500 characters, no control character).
  reason: string
}

export class StaffAccountNotFound extends Error {
  constructor() {
    super('No unrevoked staff account has this e-mail')
    this.name = 'StaffAccountNotFound'
  }
}

export class StaffAccountNotRecoverable extends Error {
  constructor(readonly status: string) {
    super(`The staff account is ${status}`)
    this.name = 'StaffAccountNotRecoverable'
  }
}

const CLEARED = ['mfa_totp_secret_enc', 'mfa_enabled_at', 'mfa_last_used_step']

export default class ResetStaffMfa {
  async execute(input: ResetStaffMfaInput) {
    return withTx(async (trx) => {
      const found = await trx.rawQuery('SELECT id FROM users WHERE email = ?', [input.email])
      const userId: string | undefined = found.rows[0]?.id
      if (!userId) throw new StaffAccountNotFound()
      const staff = await trx.rawQuery(
        `SELECT role FROM platform_staff
          WHERE user_id = ? AND revoked_at IS NULL FOR UPDATE`,
        [userId]
      )
      const role: string | undefined = staff.rows[0]?.role
      if (!role) throw new StaffAccountNotFound()
      // Users are never deleted, so the row read above is still there; status and MFA are read under its lock.
      const locked = await trx.rawQuery(
        `SELECT id, status, mfa_enabled_at IS NOT NULL AS had_mfa
           FROM users WHERE id = ? FOR NO KEY UPDATE`,
        [userId]
      )
      const user: { id: string; status: string; had_mfa: boolean } = locked.rows[0]
      const pending = user.status === 'pending_verification'
      if (user.status !== 'active' && !pending) throw new StaffAccountNotRecoverable(user.status)

      await trx.rawQuery(
        `UPDATE users
            SET mfa_totp_secret_enc = NULL, mfa_enabled_at = NULL, mfa_last_used_step = NULL,
                security_stamp = gen_random_uuid()
          WHERE id = ?`,
        [user.id]
      )

      const tokens = []
      if (pending) tokens.push(await issueUserToken(trx, user.id, 'password_reset'))
      tokens.push(await issueUserToken(trx, user.id, 'mfa_enrollment'))

      await recordAudit(trx, {
        actorType: 'system',
        action: 'platform_staff.mfa_reset',
        subjectType: 'user',
        subjectId: user.id,
        reason: input.reason,
        changes: {
          role,
          mode: 'recover',
          had_mfa: user.had_mfa,
          invitation_reissued: pending,
          cleared: CLEARED,
        },
      })
      raiseAlert('staff_privilege_change', { user_id: user.id, change: 'mfa_reset' }, trx)

      return {
        userId: user.id,
        role,
        maskedEmail: maskEmail(input.email),
        tokens: tokens.map(({ purpose, lifetimeSeconds }) => ({ purpose, lifetimeSeconds })),
      }
    })
  }
}
