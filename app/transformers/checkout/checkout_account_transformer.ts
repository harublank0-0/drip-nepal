import type { OwnAccount } from '#modules/identity/queries'

/*
 * The `account` prop of the checkout page (docs/08 §2.2, §11.6; 02 J-05;
 * 01 AC-FR-CHK-001-2; R1-S part 4g-ii): the facts the page needs before it asks
 * anything, and nothing else of the account (T-SEC-036): no email, ID or status, and
 * no phone but its last four digits (07 §5.5).
 *
 * - `email_verified`: the account is `active`. `confirmEmail` and `resetPassword`
 *   set `status` and `email_verified_at` together (07 §3.12), and `quoteCheckout`
 *   and `placeOrder` check both; a `pending_verification` account is not
 *   verified, and the API would answer 403 `EMAIL_NOT_VERIFIED`. No other status
 *   keeps a session (07 §3.3 row 1).
 * - `has_phone`: the account holds a mobile number (`phone_last4`). One made
 *   before the number was required has none, and the page asks for it before
 *   the review step (`placeOrder` would answer 422 `required` on `phone`).
 * - `full_name` and `phone_last4`: the add-address form starts with the name, and says
 *   that a number left empty is the account's own, which `createAddress` fills in.
 */
export function checkoutAccountJson(
  account: Pick<OwnAccount, 'status' | 'fullName' | 'phoneLast4'>
) {
  return {
    email_verified: account.status === 'active',
    has_phone: account.phoneLast4 !== null,
    full_name: account.fullName,
    phone_last4: account.phoneLast4,
  }
}
