import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { formatDateTime } from '@shared/format/date'
import { t } from '~/lib/i18n'
import { Badge } from '~/components/ui/badge'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'
import { StatusBadge } from '~/components/common/status_badge'
import {
  AddCourierAccountDialog,
  DisableCourierAccountDialog,
  RekeyCourierAccountDialog,
} from '~/components/seller/courier_account_dialogs'
import { useControlSize } from '~/components/forms/control_size'
import { cn } from '~/lib/utils'

/*
 * "Nepal Can Move accounts", the Courier section's account list (docs/08 §2.5 "Courier
 * section of Shipping" row; 04a §9.9; R1-S part 6c-i): each account the shop may use,
 * from the page's `logistics` prop (what `getLogisticsSettings` answers), with its name,
 * whose it is (the shop's own or DripNepal's), the environment, its status as a badge with
 * a line on what to do, and when the courier accepted it. A disabled account is not
 * listed, and no account carries its credentials (T-SEC-040).
 *
 * For the owner (`shop.courier_accounts.manage`), each own account also shows its
 * callback address, which the server sends to the owner only (`callback_url`), in a
 * read-only field with a Copy button, to register in the courier's portal; and the
 * actions: "Add Nepal Can Move account", and per own account "Re-key" and "Disable"
 * (courier_account_dialogs.tsx). A platform-owned account has neither: staff manage it.
 * Other roles see the list with a line saying the owner manages accounts. Each write
 * reads the `logistics` prop again.
 */
export type LogisticsSettings = {
  fulfillment_mode: string
  default_account_id: string | null
  is_enabled: boolean
  version: number
}

export type CourierAccount = {
  id: string
  provider_code: string
  owner_type: string
  name: string
  environment: string
  external_account_ref: string | null
  status: string
  verified_at: string | null
  disabled_at: string | null
  version: number
  // For the owner only, on the shop's own accounts; null otherwise.
  callback_url: string | null
}

export type ShopLogistics = { settings: LogisticsSettings; accounts: CourierAccount[] }

const STATUS_HELP: Record<string, Parameters<typeof t>[0]> = {
  pending: 'seller.shipping.courier.status_help.pending',
  invalid: 'seller.shipping.courier.status_help.invalid',
  suspended: 'seller.shipping.courier.status_help.suspended',
}

const OWNER_LABEL: Record<string, Parameters<typeof t>[0]> = {
  shop: 'seller.shipping.courier.owner.shop',
  platform: 'seller.shipping.courier.owner.platform',
}

const ENVIRONMENT_LABEL: Record<string, Parameters<typeof t>[0]> = {
  sandbox: 'seller.shipping.courier.environment.sandbox',
  production: 'seller.shipping.courier.environment.production',
}

const label = (map: Record<string, Parameters<typeof t>[0]>, value: string) =>
  Object.hasOwn(map, value) ? t(map[value]) : value

const ACTION_BUTTON = 'h-11 text-base md:h-9 md:text-sm'

type Opened = { kind: 'rekey' | 'disable'; account: CourierAccount } | null

export function CourierAccounts({
  accounts,
  slug,
  isOwner,
}: {
  accounts: CourierAccount[]
  slug: string
  // The caller holds `shop.courier_accounts.manage` (the owner).
  isOwner: boolean
}) {
  const size = useControlSize()
  const [opened, setOpened] = useState<Opened>(null)
  const [open, setOpen] = useState(false)
  const [turn, setTurn] = useState(0)
  const pressed = useRef<HTMLElement | null>(null)
  // The account the dialog acted on is going away (disabled): its row and button with it.
  const gone = useRef(false)
  const headingRef = useRef<HTMLHeadingElement>(null)

  function show(kind: 'rekey' | 'disable', account: CourierAccount, button: HTMLElement) {
    pressed.current = button
    gone.current = false
    setOpened({ kind, account })
    setTurn((previous) => previous + 1)
    setOpen(true)
  }

  /*
   * Back to the button that opened the dialog, or to the list's heading when that button is
   * gone or about to go (08 §7.3 rule 1): a disabled account's row leaves the list when the
   * reload lands, after the dialog has closed, so its button is still there at this moment.
   */
  function onCloseAutoFocus(event: Event) {
    event.preventDefault()
    const button = pressed.current
    if (button?.isConnected && !gone.current) button.focus()
    else headingRef.current?.focus()
  }

  async function copy(account: CourierAccount) {
    if (!account.callback_url) return
    try {
      await navigator.clipboard.writeText(account.callback_url)
      toast.success(t('seller.shipping.courier.callback_copied'))
    } catch {
      toast.error(t('seller.shipping.courier.callback_copy_failed'))
    }
  }

  return (
    <div className="space-y-4">
      <h3
        ref={headingRef}
        tabIndex={-1}
        id="courier-accounts-heading"
        className="font-heading text-lg font-semibold tracking-tight outline-none"
      >
        {t('seller.shipping.courier.accounts_heading')}
      </h3>
      {!isOwner && (
        <p className="text-muted-foreground text-sm">
          {t('seller.shipping.courier.accounts_owner_only')}
        </p>
      )}
      {accounts.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          {t('seller.shipping.courier.accounts_empty')}
        </p>
      ) : (
        <ul className="space-y-3" aria-labelledby="courier-accounts-heading">
          {accounts.map((account) => {
            const own = account.owner_type === 'shop'
            const help = Object.hasOwn(STATUS_HELP, account.status)
              ? STATUS_HELP[account.status]
              : null
            const callbackId = `courier-callback-${account.id}`
            return (
              <li key={account.id} className="bg-card space-y-3 rounded-lg border p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium break-words">{account.name}</span>
                  <StatusBadge entity="courier_account" state={account.status} />
                  <Badge variant="secondary">{label(OWNER_LABEL, account.owner_type)}</Badge>
                  <Badge variant="outline">{label(ENVIRONMENT_LABEL, account.environment)}</Badge>
                </div>
                {help && <p className="text-sm">{t(help)}</p>}
                {account.verified_at && account.status === 'active' && (
                  <p className="text-muted-foreground text-sm">
                    {t('seller.shipping.courier.verified', {
                      time: formatDateTime(account.verified_at),
                    })}
                  </p>
                )}
                {isOwner && own && account.callback_url && (
                  <div className="space-y-2">
                    <label htmlFor={callbackId} className="text-sm font-medium">
                      {t('seller.shipping.courier.callback_label')}
                    </label>
                    <p id={`${callbackId}-help`} className="text-muted-foreground text-sm">
                      {t('seller.shipping.courier.callback_help')}
                    </p>
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <Input
                        id={callbackId}
                        readOnly
                        value={account.callback_url}
                        aria-describedby={`${callbackId}-help`}
                        onFocus={(event) => event.currentTarget.select()}
                        className={cn(size.box, 'font-mono text-xs')}
                      />
                      <Button
                        type="button"
                        variant="outline"
                        className={ACTION_BUTTON}
                        aria-label={t('seller.shipping.courier.callback_copy_name', {
                          name: account.name,
                        })}
                        onClick={() => void copy(account)}
                      >
                        {t('seller.shipping.courier.callback_copy')}
                      </Button>
                    </div>
                  </div>
                )}
                {isOwner && own && (
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      className={ACTION_BUTTON}
                      aria-label={t('seller.shipping.courier.rekey_name', { name: account.name })}
                      onClick={(event) => show('rekey', account, event.currentTarget)}
                    >
                      {t('seller.shipping.courier.rekey')}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      className={ACTION_BUTTON}
                      aria-label={t('seller.shipping.courier.disable_name', {
                        name: account.name,
                      })}
                      onClick={(event) => show('disable', account, event.currentTarget)}
                    >
                      {t('seller.shipping.courier.disable')}
                    </Button>
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {isOwner && <AddCourierAccountDialog slug={slug} />}
      {opened?.kind === 'rekey' && (
        <RekeyCourierAccountDialog
          key={turn}
          slug={slug}
          account={opened.account}
          open={open}
          onOpenChange={setOpen}
          onCloseAutoFocus={onCloseAutoFocus}
        />
      )}
      {opened?.kind === 'disable' && (
        <DisableCourierAccountDialog
          key={turn}
          slug={slug}
          account={opened.account}
          open={open}
          onOpenChange={setOpen}
          onCloseAutoFocus={onCloseAutoFocus}
          onGone={() => {
            gone.current = true
          }}
        />
      )}
    </div>
  )
}
