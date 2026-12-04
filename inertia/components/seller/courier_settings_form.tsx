import { useEffect, useRef, useState } from 'react'
import { router } from '@inertiajs/react'
import type { Problem } from '@shared/api/problem'
import { splitServerErrors } from '@shared/api/problem'
import {
  accountsForMode,
  courierModeChoices,
  initialDefaultAccount,
  logisticsSettingsBody,
  type FulfillmentMode,
} from '@shared/ui/courier_settings'
import { client } from '~/client'
import { useApiMutation } from '~/hooks/use_api_mutation'
import { messageFor, PENDING_BUTTON } from '~/lib/forms'
import { t } from '~/lib/i18n'
import { Alert, AlertDescription, AlertTitle } from '~/components/ui/alert'
import { Button } from '~/components/ui/button'
import { ChoiceField } from '~/components/forms/choice_field'
import { ProblemAlert } from '~/components/forms/problem_alert'
import { RateLimitNotice } from '~/components/forms/rate_limit_notice'
import type { CourierAccount, LogisticsSettings } from '~/components/seller/courier_accounts'

/*
 * "How you send parcels", the Courier section's settings (docs/08 §2.5 "Courier section
 * of Shipping" row; 04a §9.11; R1-S part 6c-i): the fulfilment mode and, for the two
 * courier modes, the account to book with, saved by `replaceLogisticsSettings` ⟳ with
 * `If-Match` on the settings' version (a shop with no settings row has version 0). Which
 * modes are offered is `courierModeChoices` (shared/ui/courier_settings.ts); the server
 * decides. The default-account list holds the active accounts of the mode's owner type,
 * and a single one is chosen for the seller.
 *
 * A 412 keeps the choice and offers "Keep my changes" (the same values on the version
 * saved now) and "Discard mine and reload" (docs/08 §7.1). A 422 shows under its field;
 * a refusal of the shop's status or the caller's role reads the page again. The page
 * mounts the form per settings version (`key`), so a reload after a save, a discard or a
 * disabled default account starts it from what is saved; `onSaved` and `onEdited` let the
 * page say "saved" until the next change.
 * While staff have switched the shop's courier booking off (`is_enabled` false), a notice
 * says so; the choice can still be saved.
 */
const MODE_LABEL: Record<FulfillmentMode, Parameters<typeof t>[0]> = {
  manual: 'seller.shipping.courier.mode.manual',
  vendor: 'seller.shipping.courier.mode.vendor',
  platform: 'seller.shipping.courier.mode.platform',
}
const MODE_HELP: Record<FulfillmentMode, Parameters<typeof t>[0]> = {
  manual: 'seller.shipping.courier.mode.manual_help',
  vendor: 'seller.shipping.courier.mode.vendor_help',
  platform: 'seller.shipping.courier.mode.platform_help',
}
const MODE_UNAVAILABLE: Partial<Record<FulfillmentMode, Parameters<typeof t>[0]>> = {
  vendor: 'seller.shipping.courier.mode.vendor_unavailable',
  platform: 'seller.shipping.courier.mode.platform_unavailable',
}

const DEFAULT_ACCOUNT_ID = 'courier-default-account'
const RATE_LIMIT_ID = 'courier-settings-rate-limit'
const KNOWN = new Set(['fulfillment_mode', 'default_account_id'])

// The 412's `current`, when it is the settings; anything else reads as "reload".
function conflictSettings(problem: Problem): LogisticsSettings | null {
  const current = problem.current
  return typeof current === 'object' && current !== null && 'fulfillment_mode' in current
    ? (current as LogisticsSettings)
    : null
}

const asMode = (value: string): FulfillmentMode =>
  value === 'vendor' || value === 'platform' ? value : 'manual'

export function CourierSettingsForm({
  settings,
  accounts,
  slug,
  onSaved,
  onEdited,
}: {
  settings: LogisticsSettings
  accounts: CourierAccount[]
  slug: string
  // The page says "saved" once a save goes through, until the next change.
  onSaved: () => void
  onEdited: () => void
}) {
  const mutation = useApiMutation()
  const savedMode = asMode(settings.fulfillment_mode)
  const [mode, setMode] = useState<FulfillmentMode>(savedMode)
  const [defaultId, setDefaultId] = useState(() =>
    initialDefaultAccount(savedMode, settings.default_account_id, accounts)
  )
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({})
  const [problem, setProblem] = useState<Problem | null>(null)
  const [offline, setOffline] = useState(false)
  // The settings as saved now, after a 412; null otherwise.
  const [conflict, setConflict] = useState<LogisticsSettings | null>(null)
  const conflictRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (conflict) conflictRef.current?.focus()
  }, [conflict])

  const choices = courierModeChoices(settings.fulfillment_mode, accounts)
  const listed = accountsForMode(mode, accounts)
  const blocked = mutation.pending || mutation.retryIn > 0

  function choose(next: FulfillmentMode) {
    onEdited()
    setMode(next)
    setDefaultId(initialDefaultAccount(next, settings.default_account_id, accounts))
    setFieldErrors({})
  }

  async function save() {
    if (blocked) return
    setProblem(null)
    setOffline(false)
    setFieldErrors({})
    const version = conflict?.version ?? settings.version
    const outcome = await mutation.run(() =>
      client.request('replaceLogisticsSettings', {
        params: { shopSlug: slug },
        body: logisticsSettingsBody(mode, defaultId),
        headers: { 'If-Match': `"${version}"` },
        timeout: 30_000,
      })
    )
    if (!outcome) return
    if (outcome.ok) {
      setConflict(null)
      onSaved()
      router.reload({ only: ['logistics'] })
      return
    }
    if ('offline' in outcome) {
      setOffline(true)
      return
    }
    const found = outcome.problem
    // useApiMutation shows the wait next to the button.
    if (found.code === 'RATE_LIMITED') return
    if (found.code === 'VERSION_CONFLICT') {
      const current = conflictSettings(found)
      if (current) setConflict(current)
      else setProblem(found)
      return
    }
    // Suspended, closed or the role changed since the page opened: the page reads its props again.
    if (found.code === 'SHOP_NOT_ACTIVE' || found.code === 'FORBIDDEN') {
      router.reload()
      return
    }
    const split = splitServerErrors(found, KNOWN, messageFor)
    setFieldErrors(Object.fromEntries(split.fields))
    setProblem(split.fields.size > 0 && split.formLevel.length === 0 ? null : found)
  }

  return (
    <form
      className="space-y-4"
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        void save()
      }}
    >
      {!settings.is_enabled && (
        <Alert role="status">
          <AlertDescription>{t('seller.shipping.courier.booking_off')}</AlertDescription>
        </Alert>
      )}
      <fieldset
        className="space-y-3"
        aria-describedby={fieldErrors.fulfillment_mode ? 'courier-mode-error' : undefined}
      >
        <legend className="sr-only">{t('seller.shipping.courier.mode_legend')}</legend>
        {choices.map((choice) => {
          const id = `courier-mode-${choice.mode}`
          const unavailable = choice.enabled ? undefined : MODE_UNAVAILABLE[choice.mode]
          return (
            <label
              key={choice.mode}
              htmlFor={id}
              className="has-[:checked]:border-primary has-[:checked]:bg-muted/40 has-[:focus-visible]:ring-ring/50 has-[:disabled]:text-muted-foreground grid min-h-11 cursor-pointer grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 rounded-lg border p-3 text-sm has-[:disabled]:cursor-not-allowed has-[:focus-visible]:ring-3"
            >
              <input
                id={id}
                type="radio"
                name="courier-mode"
                value={choice.mode}
                checked={mode === choice.mode}
                disabled={!choice.enabled}
                aria-describedby={`${id}-help`}
                onChange={() => choose(choice.mode)}
                className="accent-primary row-span-2 mt-0.5 size-4 shrink-0"
              />
              <span className="font-medium">{t(MODE_LABEL[choice.mode])}</span>
              <span id={`${id}-help`}>{t(unavailable ?? MODE_HELP[choice.mode])}</span>
            </label>
          )
        })}
        {fieldErrors.fulfillment_mode && (
          <p id="courier-mode-error" className="text-destructive text-sm">
            {fieldErrors.fulfillment_mode.join(' ')}
          </p>
        )}
      </fieldset>
      {mode !== 'manual' && (
        <ChoiceField
          id={DEFAULT_ACCOUNT_ID}
          label={t('seller.shipping.courier.default_account')}
          placeholder={t('seller.shipping.courier.default_account_placeholder')}
          value={defaultId}
          options={listed.map((account) => ({ value: account.id, label: account.name }))}
          errors={fieldErrors.default_account_id ?? []}
          triggerClassName="h-11"
          onChange={(next) => {
            onEdited()
            setDefaultId(next)
            setFieldErrors((previous) => ({ ...previous, default_account_id: [] }))
          }}
        />
      )}
      {conflict && (
        <Alert ref={conflictRef} tabIndex={-1} role="alert" className="outline-none">
          <AlertTitle>{t('seller.shipping.courier.conflict_title')}</AlertTitle>
          <AlertDescription>
            <p>{t('seller.shipping.courier.conflict_body')}</p>
            <div className="mt-2 flex flex-col gap-3 sm:flex-row">
              <Button
                type="submit"
                className={`h-11 w-full text-base sm:w-auto ${PENDING_BUTTON}`}
                aria-disabled={blocked || undefined}
                aria-describedby={mutation.retryIn > 0 ? RATE_LIMIT_ID : undefined}
              >
                {t('seller.shipping.courier.conflict_keep')}
              </Button>
              <Button
                type="button"
                variant="outline"
                className={`h-11 w-full text-base sm:w-auto ${PENDING_BUTTON}`}
                aria-disabled={blocked || undefined}
                onClick={() => {
                  if (!blocked) router.reload({ only: ['logistics'] })
                }}
              >
                {t('seller.shipping.courier.conflict_discard')}
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      )}
      <ProblemAlert problem={problem} offline={offline} />
      {!conflict && (
        <Button
          type="submit"
          className={`h-11 w-full text-base sm:w-auto ${PENDING_BUTTON}`}
          aria-disabled={blocked || undefined}
          aria-describedby={mutation.retryIn > 0 ? RATE_LIMIT_ID : undefined}
        >
          {mutation.pending
            ? t('seller.shipping.courier.saving')
            : t('seller.shipping.courier.save')}
        </Button>
      )}
      <RateLimitNotice id={RATE_LIMIT_ID} seconds={mutation.retryIn} />
    </form>
  )
}
