import { useRef, useState } from 'react'
import { useForm } from '@tanstack/react-form'
import { toast } from 'sonner'
import type { Problem } from '@shared/api/problem'
import { LOW_STOCK_MOST } from '@shared/constants/inventory'
import { client } from '~/client'
import { useApiMutation } from '~/hooks/use_api_mutation'
import { useErrorReport } from '~/hooks/use_error_report'
import { applyServerErrors, changeAndRecheck, PENDING_BUTTON } from '~/lib/forms'
import { t } from '~/lib/i18n'
import { ErrorSummary } from '~/components/forms/error_summary'
import { ProblemAlert } from '~/components/forms/problem_alert'
import { RateLimitNotice } from '~/components/forms/rate_limit_notice'
import { TextField } from '~/components/forms/text_field'
import { quantityMessage } from '~/components/seller/stock_dialogs'
import { Button } from '~/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '~/components/ui/dialog'

/*
 * How few units left the shop calls running low (docs/08 §2.5 `/inventory`; 01 AC-FR-INV-004-1): the
 * number in force in a sentence, for everyone who sees the page, and "Change" for a member who may
 * change stock. The dialog sends `setLowStockThreshold`, which sets the whole of it, so pressing twice
 * or trying again after a lost answer is safe without a key. After a save the list is read again:
 * its marks, "Running low" and the numbers on the tabs all follow the number.
 */
const FIELDS = [{ name: 'units', id: 'low-stock-units' }] as const
const KNOWN = new Set(FIELDS.map((field) => field.name))
const RATE_LIMIT_ID = 'low-stock-rate-limit'

const unitsMessage = (text: string) => quantityMessage(text, 0, LOW_STOCK_MOST)

export function LowStockSetting({
  shopSlug,
  threshold,
  mayChange,
  onChanged,
}: {
  shopSlug: string
  threshold: number
  mayChange: boolean
  onChanged: () => void
}) {
  // Each opening is a new `turn`, so the dialog starts at the number in force.
  const [turn, setTurn] = useState(0)
  const [open, setOpen] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  return (
    <div className="text-muted-foreground flex flex-wrap items-center gap-x-3 text-sm">
      <p>{t('seller.stock.low.rule', { count: threshold })}</p>
      {mayChange && (
        <Button
          ref={button}
          type="button"
          variant="link"
          className="text-link min-h-11 px-0 underline md:min-h-8"
          aria-label={t('seller.stock.low.change_label')}
          onClick={() => {
            setTurn((now) => now + 1)
            setOpen(true)
          }}
        >
          {t('seller.stock.low.change')}
        </Button>
      )}
      {turn > 0 && (
        <LowStockDialog
          key={turn}
          shopSlug={shopSlug}
          threshold={threshold}
          open={open}
          onOpenChange={setOpen}
          onChanged={onChanged}
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            button.current?.focus()
          }}
        />
      )}
    </div>
  )
}

function LowStockDialog({
  shopSlug,
  threshold,
  open,
  onOpenChange,
  onChanged,
  onCloseAutoFocus,
}: {
  shopSlug: string
  threshold: number
  open: boolean
  onOpenChange: (open: boolean) => void
  onChanged: () => void
  onCloseAutoFocus: (event: Event) => void
}) {
  const mutation = useApiMutation()
  const report = useErrorReport(FIELDS)
  const [problem, setProblem] = useState<Problem | null>(null)
  const [offline, setOffline] = useState(false)

  const form = useForm({
    defaultValues: { units: String(threshold) },
    canSubmitWhenInvalid: true,
    onSubmitInvalid: ({ formApi }) => {
      resetMessages()
      report.failed(formApi)
    },
    onSubmit: async ({ value, formApi }) => {
      resetMessages()
      report.clear()
      const units = Number(value.units.trim())
      const outcome = await mutation.run(() =>
        client.request('setLowStockThreshold', {
          params: { shopSlug },
          body: { units },
          timeout: 30_000,
        })
      )
      if (!outcome) return
      if (outcome.ok) {
        toast.success(t('seller.stock.low.saved'))
        onChanged()
        onOpenChange(false)
        return
      }
      if ('offline' in outcome) {
        setOffline(true)
        return
      }
      const found = outcome.problem
      // useApiMutation shows the wait next to the button.
      if (found.code === 'RATE_LIMITED') return
      if (found.errors?.length) {
        report.failed(formApi, applyServerErrors(formApi, found, KNOWN))
        return
      }
      setProblem(found)
      // The shop's status or the member's role changed, so what the page offers is read again.
      if (found.code === 'SHOP_NOT_ACTIVE' || found.code === 'FORBIDDEN') onChanged()
    },
  })

  function resetMessages() {
    setProblem(null)
    setOffline(false)
  }

  function requestClose() {
    if (mutation.pending) return
    onOpenChange(false)
  }

  const blocked = mutation.pending || mutation.retryIn > 0

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : requestClose())}>
      <DialogContent
        onInteractOutside={(event) => event.preventDefault()}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeader>
          <DialogTitle>{t('seller.stock.low.title')}</DialogTitle>
          <DialogDescription>{t('seller.stock.low.description')}</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            void form.handleSubmit()
          }}
        >
          <ErrorSummary form={form} summary={report.summary} summaryRef={report.summaryRef} />
          <form.Field
            name="units"
            validators={{
              onBlur: ({ value }) => unitsMessage(value),
              onSubmit: ({ value }) => unitsMessage(value),
            }}
          >
            {(field) => (
              <TextField
                id="low-stock-units"
                label={t('seller.stock.low.units')}
                description={t('seller.stock.low.units_help')}
                inputMode="numeric"
                autoComplete="off"
                value={field.state.value}
                errors={field.state.meta.errors}
                onChange={(value) => changeAndRecheck(field, value)}
                onBlur={field.handleBlur}
              />
            )}
          </form.Field>
          <ProblemAlert problem={problem} offline={offline} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={requestClose}>
              {t('common.form.cancel')}
            </Button>
            <Button
              type="submit"
              aria-disabled={blocked || undefined}
              aria-describedby={mutation.retryIn > 0 ? RATE_LIMIT_ID : undefined}
              className={PENDING_BUTTON}
            >
              {mutation.pending ? t('seller.stock.saving') : t('seller.stock.low.submit')}
            </Button>
          </DialogFooter>
          <RateLimitNotice id={RATE_LIMIT_ID} seconds={mutation.retryIn} />
        </form>
      </DialogContent>
    </Dialog>
  )
}
