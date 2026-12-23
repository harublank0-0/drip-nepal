import { useRef, useState, type RefObject } from 'react'
import { router, usePage } from '@inertiajs/react'
import type { Data } from '@generated/data'
import type { Problem } from '@shared/api/problem'
import { CUSTOMER_CANCEL_REASONS, type CustomerCancelReason } from '@shared/constants/orders'
import { toNepalMobileE164 } from '@shared/format/phone'
import { client } from '~/client'
import { useApiMutation } from '~/hooks/use_api_mutation'
import { useIntentKey } from '~/hooks/use_intent_key'
import { announce } from '~/lib/announce'
import { apiCall } from '~/lib/api'
import { retryForGuest } from '~/lib/guest_session'
import { t } from '~/lib/track_text'
import { ConfirmDialog } from '~/components/common/confirm_dialog'
import { ChoiceField } from '~/components/forms/choice_field'
import { NepalPhoneInput } from '~/components/forms/nepal_phone_input'
import { ProblemAlert } from '~/components/forms/problem_alert'

/*
 * The dialog of "Cancel order" (docs/08 §3.1; 06 §13.4): why, and for a guest
 * the order's mobile number again, so a forwarded tracking link alone cancels
 * nothing. A signed-in customer sends `cancelMyShopOrder`, a guest
 * `cancelTrackedShopOrder`, with one `Idempotency-Key` per intent. A refusal
 * because the package moved on (409) says why, and the page is read again only
 * when the dialog closes, since reading it takes the button and this dialog
 * away. Focus goes back to the button, or to the heading when the button is
 * going (docs/08 §7.3 rule 1).
 */
const REASON_ID = 'cancel-reason'
const PHONE_ID = 'cancel-phone'

/*
 * A guest's session ends after 2 idle hours, and the new one that a refused cancel brings lists no
 * order (docs/07 §3.3; T-UI-089, T-ORD-114). So the order is looked up again with the number typed
 * here before the cancel goes out once more. A number that finds nothing says yes too: the cancel
 * then answers that it is the wrong one.
 */
async function foundAgain(orderNumber: string, phone: string): Promise<boolean> {
  const found = await apiCall(() =>
    client.request('lookupOrder', {
      body: { order_number: orderNumber, phone },
      timeout: 30_000,
    })
  )
  return found.ok || ('problem' in found && found.problem.code === 'NOT_FOUND')
}

export default function CancelDialog({
  orderNumber,
  shopOrderNumber,
  byCourier,
  open,
  onOpenChange,
  opener,
}: {
  orderNumber: string
  shopOrderNumber: string
  byCourier: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  // The button that opened the dialog.
  opener: RefObject<HTMLButtonElement | null>
}) {
  const guest = !usePage<Data.SharedProps>().props.user
  const mutation = useApiMutation()
  const intentKey = useIntentKey<{ reason: string; phone: string }>()
  const [reason, setReason] = useState<CustomerCancelReason | ''>('')
  const [phone, setPhone] = useState('')
  const [missing, setMissing] = useState<{ reason?: string; phone?: string }>({})
  const [problem, setProblem] = useState<Problem | null>(null)
  const [offline, setOffline] = useState(false)
  // The package is cancelled, or has moved on: its button is about to leave the page.
  const over = useRef<'cancelled' | 'moved' | null>(null)

  function close(next: boolean) {
    onOpenChange(next)
    if (next) return
    // The next opening starts without this one's messages.
    setProblem(null)
    setOffline(false)
    setMissing({})
    if (over.current === 'moved') router.reload()
  }

  async function cancel() {
    setProblem(null)
    setOffline(false)
    const e164 = toNepalMobileE164(phone)
    const errors = {
      ...(reason === '' ? { reason: t('track.cancel.reason_required') } : {}),
      ...(guest && e164 === null ? { phone: t('track.form.phone_rule') } : {}),
    }
    setMissing(errors)
    if (reason === '' || (guest && e164 === null)) {
      document.getElementById(reason === '' ? REASON_ID : PHONE_ID)?.focus()
      return
    }
    const key = intentKey.for({ reason, phone })
    const options = {
      params: { orderNumber, shopOrderNumber },
      headers: { 'Idempotency-Key': key },
      timeout: 30_000,
    }
    const send = async () => {
      const answer = guest
        ? await client.request('cancelTrackedShopOrder', {
            ...options,
            body: { reason, phone: e164! },
          })
        : await client.request('cancelMyShopOrder', { ...options, body: { reason } })
      return answer.data.status
    }
    const outcome = await mutation.run(
      retryForGuest(guest, send, () => foundAgain(orderNumber, e164 ?? ''))
    )
    if (!outcome) return
    if (outcome.ok) {
      over.current = 'cancelled'
      onOpenChange(false)
      // What the server did, which the page's own state may be behind on.
      announce(t(outcome.data === 'cancelled' ? 'track.cancel.done' : 'track.cancel.asked'))
      router.reload()
      return
    }
    // After a timeout it may be cancelled: the values and the key stay, so a retry replays.
    if ('offline' in outcome) {
      setOffline(true)
      return
    }
    const found = outcome.problem
    if (found.code === 'RATE_LIMITED') return
    if (guest && found.code === 'NOT_FOUND') {
      setMissing({ phone: t('track.cancel.wrong_phone') })
      document.getElementById(PHONE_ID)?.focus()
      return
    }
    setProblem(found)
    if (found.code === 'INVALID_STATE_TRANSITION') over.current = 'moved'
  }

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={close}
      onCloseAutoFocus={(event) => {
        event.preventDefault()
        const button = over.current === null ? opener.current : null
        over.current = null
        ;(button ?? document.querySelector<HTMLElement>('#main h1'))?.focus()
      }}
      title={t('track.cancel.title', { number: shopOrderNumber })}
      consequence={t(byCourier ? 'track.cancel.consequence_courier' : 'track.cancel.consequence')}
      confirmLabel={t('track.cancel.open')}
      pendingLabel={t('track.cancel.pending')}
      dismissLabel={t('track.cancel.keep')}
      pending={mutation.pending}
      retryIn={mutation.retryIn}
      onConfirm={() => void cancel()}
    >
      <ChoiceField
        id={REASON_ID}
        label={t('track.cancel.reason_label')}
        placeholder={t('track.cancel.reason_placeholder')}
        value={reason}
        options={CUSTOMER_CANCEL_REASONS.map((value) => ({
          value,
          label: t(`track.cancel.reason.${value}`),
        }))}
        errors={missing.reason ? [missing.reason] : []}
        onChange={(next) => {
          setReason(next as CustomerCancelReason)
          setMissing((previous) => ({ ...previous, reason: undefined }))
        }}
      />
      {guest && (
        <NepalPhoneInput
          id={PHONE_ID}
          label={t('track.cancel.phone_label')}
          description={t('track.cancel.phone_help')}
          value={phone}
          errors={missing.phone ? [missing.phone] : []}
          onChange={(value) => {
            setPhone(value)
            setMissing((previous) => ({ ...previous, phone: undefined }))
          }}
          onBlur={() => undefined}
        />
      )}
      <ProblemAlert problem={problem} offline={offline} entity="shop_order" />
    </ConfirmDialog>
  )
}
