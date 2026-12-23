/*
 * What the Courier section of the seller's Shipping page offers (docs/08 §2.5 "Courier
 * section of Shipping" row; 04a §9.11; OD-56, OD-58; R1-S part 6c-i), pure so the form
 * and its test share one rule (T-UI-035). The page only offers: `replaceLogisticsSettings`
 * decides (422 `account_not_usable`, `own_account_active`).
 *
 * - "I ship parcels myself" (`manual`) is always offered.
 * - "Our Nepal Can Move account" (`vendor`) is always shown, and can be chosen once one
 *   of the shop's own accounts is `active` (a new account waits for the courier's test
 *   call as `pending`).
 * - "DripNepal's Nepal Can Move account" (`platform`) is shown only when staff allowed the
 *   shop on an `active` platform-owned account and the shop has no `active` account of its
 *   own, which the server would refuse.
 * - The mode the shop has saved is always shown, so the form never hides what is in force;
 *   it is not offered for a new choice when its account is no longer usable.
 */
export const FULFILLMENT_MODES = ['manual', 'vendor', 'platform'] as const
export type FulfillmentMode = (typeof FULFILLMENT_MODES)[number]

export type CourierAccountChoice = { id: string; owner_type: string; status: string }

export type ModeChoice = { mode: FulfillmentMode; enabled: boolean }

// The owner type of the account each mode books on (04a §9.11); `manual` has none.
const OWNER_TYPE: Record<FulfillmentMode, string | null> = {
  manual: null,
  vendor: 'shop',
  platform: 'platform',
}

const activeOf = <T extends CourierAccountChoice>(accounts: readonly T[], ownerType: string) =>
  accounts.filter((account) => account.owner_type === ownerType && account.status === 'active')

export function courierModeChoices(
  savedMode: string,
  accounts: readonly CourierAccountChoice[]
): ModeChoice[] {
  const ownActive = activeOf(accounts, 'shop').length > 0
  const platformUsable = activeOf(accounts, 'platform').length > 0 && !ownActive
  const choices: ModeChoice[] = [
    { mode: 'manual', enabled: true },
    { mode: 'vendor', enabled: ownActive },
  ]
  if (platformUsable || savedMode === 'platform') {
    choices.push({ mode: 'platform', enabled: platformUsable })
  }
  return choices
}

// The accounts the default-account choice lists for `mode`: the active ones of its owner type.
export function accountsForMode<T extends CourierAccountChoice>(
  mode: FulfillmentMode,
  accounts: readonly T[]
): T[] {
  const ownerType = OWNER_TYPE[mode]
  return ownerType === null ? [] : activeOf(accounts, ownerType)
}

/*
 * The default account the form starts with for `mode`. With an account saved for that
 * mode (`savedDefault`): that one while it is still listed, else none, so the form never
 * shows another account as if it were in force (the page says the saved one is out of
 * use). With none saved: the only account there is, else none (the seller chooses).
 */
export function initialDefaultAccount(
  mode: FulfillmentMode,
  savedDefault: string | null,
  accounts: readonly CourierAccountChoice[]
): string {
  const listed = accountsForMode(mode, accounts)
  if (savedDefault !== null) {
    return listed.some((account) => account.id === savedDefault) ? savedDefault : ''
  }
  return listed.length === 1 ? listed[0].id : ''
}

// The body of `replaceLogisticsSettings` (06 §13.8): `manual` has no account.
export function logisticsSettingsBody(
  mode: FulfillmentMode,
  defaultAccountId: string
): { fulfillment_mode: FulfillmentMode; default_account_id: string | null } {
  return {
    fulfillment_mode: mode,
    default_account_id: mode === 'manual' || defaultAccountId === '' ? null : defaultAccountId,
  }
}

// The settings as the form compares them: the mode in force and the account it books with.
export type SavedCourierSettings = {
  fulfillment_mode: string
  default_account_id: string | null
}

/*
 * Which of the two choices differ between two saved settings, for the 412's list and for whether
 * a newer version leaves the form's own part as it was (08 §7.1; T-UI-092). `is_enabled` is staff's
 * switch, not a choice of the form.
 */
export function changedCourierSettings(
  before: SavedCourierSettings,
  after: SavedCourierSettings
): ('fulfillment_mode' | 'default_account_id')[] {
  return (['fulfillment_mode', 'default_account_id'] as const).filter(
    (member) => before[member] !== after[member]
  )
}
