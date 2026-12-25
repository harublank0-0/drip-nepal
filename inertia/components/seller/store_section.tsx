import { useEffect, useRef, useState } from 'react'
import { CircleSlashIcon, CopyIcon, ExternalLinkIcon, EyeOffIcon, GlobeIcon } from 'lucide-react'
import { Link } from '@adonisjs/inertia/react'
import { router } from '@inertiajs/react'
import { toast } from 'sonner'
import type { Problem } from '@shared/api/problem'
import { waitText } from '@shared/ui/retry_wait'
import { storefrontPaths } from '@shared/ui/storefront_paths'
import {
  saveStore,
  seenBy,
  storeState,
  type SaveAnswer,
  type StoreChange,
  type StoreNow,
} from '@shared/ui/store_setup'
import { client } from '~/client'
import { useApiMutation } from '~/hooks/use_api_mutation'
import { PENDING_BUTTON } from '~/lib/forms'
import { announce } from '~/lib/announce'
import { t } from '~/lib/i18n'
import type { ApiOutcome } from '~/lib/api'
import { cn } from '~/lib/utils'
import { ConfirmDialog } from '~/components/common/confirm_dialog'
import { ProblemAlert } from '~/components/forms/problem_alert'
import { RateLimitNotice } from '~/components/forms/rate_limit_notice'
import type { SellerShop } from '~/components/seller/shop_settings_form'
import { StorePicture } from '~/components/seller/store_picture'
import { Alert, AlertDescription } from '~/components/ui/alert'
import { Button } from '~/components/ui/button'
import { Switch } from '~/components/ui/switch'

/*
 * "Your store", the first section of `/seller/{shopSlug}/settings` (docs/08 §2.5; 01 FR-SHOP-016,
 * FR-MED-003; store part S4b): whether customers can open the shop's own storefront, its link to
 * copy, the storefront and its preview, Publish and "Take back to draft", "Show in marketplace",
 * and the logo and the cover.
 *
 * - Each control saves at once with the newest version of the shop, so nothing here waits for the
 *   form's save button and nothing the form holds is lost. `updateStorefront` ⟳ takes the first
 *   two, `updateShopProfile` ⟳ the pictures.
 * - Publishing and showing in the marketplace are independent (AC-FR-SHOP-016-3): the switch works
 *   on a draft too, and says what it does then.
 * - One save at a time, and none while the form saves (`saveStore`): the buttons wait dimmed, and
 *   a picture that is ready meanwhile waits for its turn. A 412 sends the press once more when
 *   what it changes is still as shown; otherwise the section shows what is saved now and says so.
 * - A store without delivery cannot be published: the server's 422 on `shipping` shows here with
 *   the link to the delivery settings.
 * - `editable` is the profile's gate (the pictures) and `publishable` the storefront's (docs/07
 *   §4.4). A member with neither reads the state, the link and the pictures. The server decides.
 *
 * The storefront and the preview open in a new tab, so a form with unsaved text stays as it is.
 */
type Control = 'publish' | 'marketplace' | 'logo' | 'banner'

type Trouble = {
  problem?: Problem
  offline?: boolean
  // Someone else changed the same thing: the section shows what is saved now.
  moved?: boolean
}

const BUTTON = `h-11 text-base md:h-9 md:text-sm ${PENDING_BUTTON}`
const STATE_ICON = { published: GlobeIcon, draft: EyeOffIcon, closed: CircleSlashIcon } as const

export function StoreSection({
  shop,
  storeUrl,
  mediaBase,
  editable,
  publishable,
  held,
  onBusyChange,
  onSaved,
  onFound,
}: {
  shop: SellerShop
  // The store's public address, whole.
  storeUrl: string
  mediaBase: string
  editable: boolean
  publishable: boolean
  // The form's save is on its way, on the same version.
  held: boolean
  onBusyChange: (busy: boolean) => void
  onSaved: (from: number, saved: SellerShop) => void
  onFound: (current: SellerShop) => void
}) {
  const mutation = useApiMutation()
  // One for each control: what is wrong with one stays while another is used.
  const [troubles, setTroubles] = useState<Partial<Record<Control, Trouble>>>({})
  const [asking, setAsking] = useState(false)
  const publishButton = useRef<HTMLButtonElement>(null)
  const state = storeState(shop)
  const published = shop.storefront.published_at !== null
  const listed = shop.storefront.marketplace_listed
  // The switch and the button show what they were pressed for while it is being saved.
  const [asked, setAsked] = useState<StoreChange | null>(null)
  const { pending } = mutation
  const limited = mutation.retryIn > 0
  const blocked = pending || held || limited
  const StateIcon = STATE_ICON[state]
  useEffect(() => {
    onBusyChange(pending)
    return () => onBusyChange(false)
  }, [pending, onBusyChange])

  // What a save reads when its turn comes: a picture may have been chosen a minute ago.
  const now = useRef<StoreNow<SellerShop>>({ shop, busy: false, limited: false, gone: false })
  useEffect(() => {
    now.current = { shop, busy: pending || held, limited, gone: false }
  }, [shop, pending, held, limited])
  useEffect(
    () => () => {
      now.current = { ...now.current, gone: true }
    },
    []
  )

  // The seconds left of a wait, for a save whose turn comes while it runs.
  const wait = useRef(0)
  useEffect(() => {
    wait.current = mutation.retryIn
  }, [mutation.retryIn])

  async function send(change: StoreChange, version: number) {
    const options = {
      params: { shopSlug: shop.slug },
      headers: { 'If-Match': `"${version}"` },
      timeout: 30_000,
    }
    const outcome = await mutation.run(() =>
      'published' in change || 'marketplace_listed' in change
        ? client.request('updateStorefront', { ...options, body: change })
        : client.request('updateShopProfile', { ...options, body: change })
    )
    return outcome && answerOf(outcome)
  }

  const setTrouble = (at: Control, trouble?: Trouble) =>
    setTroubles((known) => ({ ...known, [at]: trouble }))

  // One change, saved now or at its turn; whether it was saved. What went wrong is shown at `at`.
  // `seen` is what the change replaces, as the seller saw it.
  async function save(
    at: Control,
    change: StoreChange,
    seen: ReturnType<typeof seenBy> = seenBy(shop, change)
  ): Promise<boolean> {
    setTrouble(at)
    const result = await saveStore({
      change,
      seen,
      now: () => now.current,
      send,
      onFound,
      pause: () => new Promise((resolve) => setTimeout(resolve, 200)),
    })
    if (result.kind === 'saved') {
      onSaved(result.from, result.shop)
      return true
    }
    if (result.kind === 'moved') setTrouble(at, { moved: true })
    // The notice was read out when the wait began; this save, at its turn, ends on it in silence.
    else if (result.kind === 'limited') {
      announce(t('common.rate_limited.wait', waitText(wait.current)), 'assertive')
    } else if (result.kind === 'offline') setTrouble(at, { offline: true })
    else if (result.kind === 'refused') {
      const { problem } = result
      // Suspended or closed since the page opened: the page says so once its props are read.
      if (problem.code === 'SHOP_NOT_ACTIVE') router.reload()
      // The wait has a notice of its own, and the sign-in page is on its way.
      else if (problem.code !== 'RATE_LIMITED' && problem.code !== 'UNAUTHENTICATED') {
        setTrouble(at, { problem })
      }
    }
    return false
  }

  // A button's press: refused while another save runs, and shown on the button until it is over.
  async function press(at: 'publish' | 'marketplace', change: StoreChange) {
    if (blocked) return false
    setAsked(change)
    const saved = await save(at, change)
    setAsked(null)
    return saved
  }

  // The top bar leads to the store only while it is open.
  const readShopAgain = () => router.reload({ only: ['current_shop'] })

  async function publish() {
    if (!(await press('publish', { published: true }))) return
    readShopAgain()
    toast.success(t('seller.store.published_done'))
  }

  async function unpublish() {
    const saved = await press('publish', { published: false })
    setAsking(false)
    if (!saved) return
    readShopAgain()
    toast.success(t('seller.store.draft_done'))
  }

  async function show(next: boolean) {
    if (!(await press('marketplace', { marketplace_listed: next }))) return
    if (!next) toast.success(t('seller.store.unlisted_done'))
    else toast.success(t(published ? 'seller.store.listed_done' : 'seller.store.listed_draft_done'))
  }

  async function changePicture(kind: 'logo' | 'banner', id: string | null, seen: string | null) {
    const saved = await save(
      kind,
      kind === 'logo' ? { logo_media_id: id } : { banner_media_id: id },
      seen
    )
    if (saved) toast.success(t(`seller.store.${kind}_${id === null ? 'removed' : 'saved'}`))
    return saved
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(storeUrl)
      toast.success(t('seller.store.link_copied'))
    } catch {
      toast.error(t('seller.store.link_copy_failed'))
    }
  }

  // Beside each control: what went wrong with it, or how long all of them must wait.
  const troubleAt = (at: Control) => (
    <>
      {troubles[at] ? <StoreTrouble trouble={troubles[at]} shopSlug={shop.slug} /> : null}
      <RateLimitNotice seconds={mutation.retryIn} />
    </>
  )
  const publishing = asked !== null && 'published' in asked
  const switchedTo =
    asked !== null && 'marketplace_listed' in asked ? asked.marketplace_listed : listed

  return (
    <section aria-labelledby="store-heading" className="space-y-6">
      <div className="space-y-2">
        <h2 id="store-heading" className="font-heading text-xl font-semibold tracking-tight">
          {t('seller.store.heading')}
        </h2>
        {/* Read out when it changes: the button that changed it keeps the focus. */}
        <p role="status" className="flex items-start gap-2">
          <StateIcon aria-hidden="true" className="mt-0.5 size-5 shrink-0" />
          <span>
            <strong className="font-medium">{t(`seller.store.state.${state}`)}</strong>{' '}
            {t(`seller.store.state_help.${state}`)}
          </span>
        </p>
      </div>

      <div className="bg-card space-y-3 rounded-lg border p-4">
        <div>
          <p id="store-link-label" className="text-muted-foreground text-sm">
            {t('seller.store.link')}
          </p>
          <p className="font-medium break-all">{storeUrl}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            className={BUTTON}
            aria-describedby="store-link-label"
            onClick={() => void copy()}
          >
            <CopyIcon aria-hidden="true" />
            {t('seller.store.copy_link')}
          </Button>
          {state === 'published' ? (
            <NewTabLink
              href={storefrontPaths(shop.slug).home}
              label={t('seller.store.view_storefront')}
            />
          ) : null}
          <NewTabLink href={`/seller/${shop.slug}/preview`} label={t('seller.store.preview')} />
          {publishable ? (
            <Button
              ref={publishButton}
              type="button"
              variant={published ? 'outline' : 'default'}
              className={BUTTON}
              aria-disabled={blocked || undefined}
              onClick={() => {
                if (blocked) return
                if (published) setAsking(true)
                else void publish()
              }}
            >
              {publishing
                ? t('seller.store.saving')
                : t(published ? 'seller.store.unpublish' : 'seller.store.publish')}
            </Button>
          ) : null}
        </div>
        {troubleAt('publish')}
      </div>

      <div className="bg-card space-y-3 rounded-lg border p-4">
        <div className="flex items-start justify-between gap-4">
          <div className="space-y-1">
            {publishable ? (
              <label htmlFor="store-marketplace" className="font-medium">
                {t('seller.store.marketplace')}
              </label>
            ) : (
              <p className="font-medium">{t('seller.store.marketplace')}</p>
            )}
            <p id="store-marketplace-help" className="text-muted-foreground text-sm">
              {t('seller.store.marketplace_help')}
              {state === 'draft' ? ` ${t('seller.store.marketplace_draft')}` : null}
            </p>
          </div>
          {publishable ? (
            <Switch
              id="store-marketplace"
              className={cn('mt-1', PENDING_BUTTON)}
              checked={switchedTo}
              aria-describedby="store-marketplace-help"
              aria-disabled={blocked || undefined}
              onCheckedChange={(next) => {
                if (!blocked) void show(next)
              }}
            />
          ) : (
            <p className="font-medium">
              {listed ? t('seller.settings.yes') : t('seller.settings.no')}
            </p>
          )}
        </div>
        {troubleAt('marketplace')}
      </div>

      {(['logo', 'banner'] as const).map((kind) => (
        <StorePicture
          key={kind}
          kind={kind}
          shopSlug={shop.slug}
          picture={shop[kind]}
          mediaBase={mediaBase}
          editable={editable}
          blocked={blocked}
          onUse={(id, seen) => changePicture(kind, id, seen)}
          onDrop={() => setTrouble(kind)}
        >
          {troubleAt(kind)}
        </StorePicture>
      ))}
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={t('seller.store.unpublish_title')}
        consequence={t('seller.store.unpublish_body')}
        confirmLabel={t('seller.store.unpublish')}
        pendingLabel={t('seller.store.saving')}
        pending={mutation.pending}
        retryIn={mutation.retryIn}
        onConfirm={() => void unpublish()}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          publishButton.current?.focus()
        }}
      />
    </section>
  )
}

function NewTabLink({ href, label }: { href: string; label: string }) {
  return (
    <Button asChild variant="outline" className={BUTTON}>
      <a href={href} target="_blank" rel="noreferrer">
        {label}
        <ExternalLinkIcon aria-hidden="true" />
        <span className="sr-only"> {t('common.new_tab')}</span>
      </a>
    </Button>
  )
}

function StoreTrouble({ trouble, shopSlug }: { trouble: Trouble; shopSlug: string }) {
  if (trouble.moved) {
    return (
      <Alert role="alert">
        <AlertDescription>{t('seller.store.moved')}</AlertDescription>
      </Alert>
    )
  }
  const delivery = trouble.problem?.errors?.find((error) => error.field === 'shipping')
  if (!delivery) return <ProblemAlert problem={trouble.problem} offline={trouble.offline} />
  return (
    <Alert role="alert">
      <AlertDescription>
        <p>{delivery.message}</p>
        <Link
          route="seller.shipping"
          routeParams={{ shopSlug }}
          className="text-link underline underline-offset-4"
        >
          {t('seller.store.set_up_delivery')}
        </Link>
      </AlertDescription>
    </Alert>
  )
}

// The shop a 412 answers with; null for any other problem.
function conflictShop(problem: Problem): SellerShop | null {
  if (problem.code !== 'VERSION_CONFLICT') return null
  const { current } = problem
  return typeof current === 'object' && current !== null && 'version' in current
    ? (current as SellerShop)
    : null
}

function answerOf(outcome: ApiOutcome<unknown>): SaveAnswer<SellerShop> {
  if (outcome.ok) return { ok: true, shop: (outcome.data as { data: SellerShop }).data }
  if ('offline' in outcome) return outcome
  return { ...outcome, current: conflictShop(outcome.problem) }
}
