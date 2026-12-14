import { useState } from 'react'
import { router } from '@inertiajs/react'
import type { Problem } from '@shared/api/problem'
import { client } from '~/client'
import { useApiMutation } from '~/hooks/use_api_mutation'
import { useIntentKey } from '~/hooks/use_intent_key'
import { t } from '~/lib/i18n'
import { ConfirmDialog } from '~/components/common/confirm_dialog'
import { ProblemAlert } from '~/components/forms/problem_alert'

/*
 * The shop's record of what Nepal Can Move did with a cancellation asked of it
 * (docs/08 §2.5 orders row; 05 §6.3; `recordCourierCancellation` ⚷; product
 * owner, 2026-12-14). Offered for a parcel on the shop's own account only. The
 * consequence says what each answer does: for a customer's request "cancelled"
 * ends the order, and "couldn't" emails them that they can refuse the parcel.
 */
export type CourierAnswer = 'cancelled' | 'cancel_declined'
// `shipments.cancel_requested_by`: `shop_order` is the customer's request.
type Requester = 'vendor' | 'shop_order'

export function CourierAnswerDialog({
  shopSlug,
  number,
  answer,
  customers,
  open,
  onOpenChange,
  onDone,
  onCloseAutoFocus,
}: {
  shopSlug: string
  number: string
  answer: CourierAnswer
  // The customer asked, not the shop.
  customers: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  onDone: () => void
  onCloseAutoFocus: (event: Event) => void
}) {
  const mutation = useApiMutation()
  const intentKey = useIntentKey<{ outcome: CourierAnswer; requested_by: Requester }>()
  const [problem, setProblem] = useState<Problem | null>(null)
  const [offline, setOffline] = useState(false)
  const cancelled = answer === 'cancelled'
  const who = customers ? 'customer' : 'shop'
  const requestedBy: Requester = customers ? 'shop_order' : 'vendor'

  async function record() {
    setProblem(null)
    setOffline(false)
    // Whose request this dialog describes; the server refuses if it has changed since.
    const body = { outcome: answer, requested_by: requestedBy }
    const key = intentKey.for(body)
    const outcome = await mutation.run(() =>
      client.request('recordCourierCancellation', {
        params: { shopSlug, shopOrderNumber: number },
        body,
        headers: { 'Idempotency-Key': key },
        timeout: 30_000,
      })
    )
    if (!outcome) return
    if (outcome.ok) {
      onOpenChange(false)
      onDone()
      return
    }
    if ('offline' in outcome) {
      setOffline(true)
      return
    }
    const found = outcome.problem
    if (found.code === 'RATE_LIMITED') return
    setProblem(found)
    // The parcel moved on, or the answer was recorded already: the page reads it again.
    if (
      found.code === 'INVALID_STATE_TRANSITION' ||
      found.code === 'NOT_FOUND' ||
      found.code === 'SHOP_NOT_ACTIVE' ||
      found.code === 'FORBIDDEN'
    ) {
      router.reload()
    }
  }

  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t(`seller.order.courier_answer.${answer}.title`, { number })}
      consequence={t(`seller.order.courier_answer.${answer}.consequence_${who}`)}
      confirmLabel={t(`seller.order.courier_answer.${answer}.confirm`)}
      pendingLabel={t('seller.order.courier_answer.pending')}
      dismissLabel={t('seller.order.courier_answer.dismiss')}
      destructive={cancelled}
      pending={mutation.pending}
      retryIn={mutation.retryIn}
      onConfirm={() => void record()}
      onCloseAutoFocus={onCloseAutoFocus}
    >
      <ProblemAlert problem={problem} offline={offline} entity="shipment" />
    </ConfirmDialog>
  )
}
