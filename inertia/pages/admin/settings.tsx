import { useId, useState, type ReactNode } from 'react'
import { Head } from '@inertiajs/react'
import { formatDateTime } from '@shared/format/date'
import type { SettingChange } from '@shared/ui/setting_changes'
import type { InertiaProps } from '~/types'
import { t } from '~/lib/i18n'
import { SettingDialog } from '~/components/admin/setting_dialog'
import { StatusBadge } from '~/components/common/status_badge'
import { useControlSize } from '~/components/forms/control_size'
import { Button } from '~/components/ui/button'

/*
 * `/admin/settings` (docs/08 §2.6, §3.1 "Settings"; 01 FR-ADM-010): checkout
 * with its message to customers, chat and the order texts, each with what is
 * true now, when it was last changed and one button for the other state. The
 * buttons are no `Switch`: every change needs a reason, so it opens a dialog and
 * nothing moves until it is confirmed. The other settings are changed through
 * the API until a page needs them.
 */
type Switch = { enabled: boolean; changed_at: string | null }
type Props = InertiaProps<{
  settings: { checkout: Switch & { banner: string }; chat: Switch; order_sms: Switch }
}>

const buttonId = (name: string) => `setting-${name}-button`

export default function AdminSettings({ settings }: Props) {
  const { checkout, chat, order_sms: orderSms } = settings
  // The change stays set while the dialog closes, so its words do not jump.
  const [change, setChange] = useState<SettingChange>('checkout_off')
  const [open, setOpen] = useState(false)
  const [opening, setOpening] = useState(0)
  const [opener, setOpener] = useState('')

  function start(next: SettingChange, from: string) {
    setChange(next)
    setOpener(from)
    setOpening((count) => count + 1)
    setOpen(true)
  }

  return (
    <>
      <Head title={t('admin.settings.title')} />
      <div className="max-w-3xl space-y-6">
        <header className="space-y-1">
          <h1 tabIndex={-1} className="text-2xl font-semibold outline-none">
            {t('admin.settings.title')}
          </h1>
          <p className="text-muted-foreground max-w-prose">{t('admin.settings.intro')}</p>
        </header>
        <div className="divide-y rounded-lg border">
          <SettingRow
            name="checkout"
            title={t('admin.settings.checkout.name')}
            state={checkout}
            on={t('admin.settings.checkout.on')}
            off={t('admin.settings.checkout.off')}
            action={t(
              checkout.enabled
                ? 'admin.settings.checkout_off.confirm'
                : 'admin.settings.checkout_on.confirm'
            )}
            onAction={() => start(checkout.enabled ? 'checkout_off' : 'checkout_on', 'checkout')}
          >
            <div className="bg-muted/50 mt-4 flex flex-wrap items-start justify-between gap-3 rounded-md p-3">
              <div className="min-w-0 flex-1 basis-60 space-y-1 text-sm">
                <h3 className="font-medium">{t('admin.settings.message.heading')}</h3>
                <p className="break-words whitespace-pre-line">
                  {checkout.banner || t('storefront.site_banner.default')}
                </p>
                {!checkout.banner && (
                  <p className="text-muted-foreground">{t('admin.settings.message.standard')}</p>
                )}
              </div>
              <SettingButton
                name="message"
                label={t('admin.settings.banner.open')}
                onClick={() => start('banner', 'message')}
              />
            </div>
          </SettingRow>
          <SettingRow
            name="chat"
            title={t('admin.settings.chat.name')}
            state={chat}
            on={t('admin.settings.chat.on')}
            off={t('admin.settings.chat.off')}
            action={t(
              chat.enabled ? 'admin.settings.chat_off.confirm' : 'admin.settings.chat_on.confirm'
            )}
            onAction={() => start(chat.enabled ? 'chat_off' : 'chat_on', 'chat')}
          />
          <SettingRow
            name="order-sms"
            title={t('admin.settings.order_sms.name')}
            state={orderSms}
            on={t('admin.settings.order_sms.on')}
            off={t('admin.settings.order_sms.off')}
            action={t(
              orderSms.enabled
                ? 'admin.settings.order_sms_off.confirm'
                : 'admin.settings.order_sms_on.confirm'
            )}
            onAction={() => start(orderSms.enabled ? 'order_sms_off' : 'order_sms_on', 'order-sms')}
          />
        </div>
      </div>
      {/* A new form for each opening, so it starts from the message stored now. */}
      <SettingDialog
        key={opening}
        change={change}
        open={open}
        storedMessage={checkout.banner}
        onClose={() => setOpen(false)}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          document.getElementById(buttonId(opener))?.focus()
        }}
      />
    </>
  )
}

function SettingRow({
  name,
  title,
  state,
  on,
  off,
  action,
  onAction,
  children,
}: {
  name: string
  title: string
  state: Switch
  // What is true while it is on, and while it is off.
  on: string
  off: string
  action: string
  onAction: () => void
  children?: ReactNode
}) {
  const headingId = useId()
  return (
    <section aria-labelledby={headingId} className="p-4 md:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-60 space-y-1">
          <div className="flex items-center gap-2">
            <h2 id={headingId} className="font-semibold">
              {title}
            </h2>
            <StatusBadge entity="setting" state={state.enabled ? 'on' : 'off'} />
          </div>
          <p className="text-sm">{state.enabled ? on : off}</p>
          <p className="text-muted-foreground text-sm">
            {state.changed_at
              ? t('admin.settings.changed', { time: formatDateTime(state.changed_at) })
              : t('admin.settings.never_changed')}
          </p>
        </div>
        <SettingButton name={name} label={action} onClick={onAction} />
      </div>
      {children}
    </section>
  )
}

function SettingButton({
  name,
  label,
  onClick,
}: {
  name: string
  label: string
  onClick: () => void
}) {
  const size = useControlSize()
  return (
    <Button
      id={buttonId(name)}
      type="button"
      variant="outline"
      className={size.box}
      aria-haspopup="dialog"
      onClick={onClick}
    >
      {label}
    </Button>
  )
}
