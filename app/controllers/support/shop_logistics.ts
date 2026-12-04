import { appUrl } from '#config/app'
import { courierCallbackToken } from '#modules/logistics/actions/courier_calls'
import { accountsUsableByShop, logisticsSettings } from '#modules/logistics/queries'
import { accountJson, settingsJson } from '#transformers/courier_transformer'

/*
 * The shop's courier settings and the accounts it may use, as `getLogisticsSettings`
 * answers them (docs/06 §13.8) and as the seller's Shipping page gets them in its
 * `logistics` prop (docs/08 §2.5 `/shipping` row; R1-S part 6c-i), built by one
 * function so the two cannot drift. Each account is `accountJson`, never its
 * credentials (T-SEC-040), plus `callback_url`: for the owner only, on the shop's own
 * accounts only, the URL with its token that the owner registers in the courier's
 * portal (2026-11-21); null otherwise, because staff register a platform-owned
 * account's callback. Disabled accounts are not listed (`accountsUsableByShop`).
 */
export async function shopLogistics(shopId: string, isOwner: boolean) {
  const settings = await logisticsSettings(shopId)
  const accounts = await accountsUsableByShop(shopId)
  return {
    settings,
    json: {
      settings: settingsJson(settings),
      accounts: accounts.map((account) => ({
        ...accountJson(account),
        callback_url:
          isOwner && account.ownerType === 'shop'
            ? callbackUrl(account.providerCode, account.id)
            : null,
      })),
    },
  }
}

function callbackUrl(providerCode: string, accountId: string) {
  const token = courierCallbackToken(accountId)
  if (!token) return null
  return `${appUrl.replace(/\/$/, '')}/api/v1/webhooks/couriers/${providerCode}/${accountId}?token=${token}`
}
