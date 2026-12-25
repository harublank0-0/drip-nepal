import { useId, useRef, useState, type FormEvent } from 'react'
import { LockIcon, TruckIcon, UserIcon, UsersIcon } from 'lucide-react'
import { splitServerErrors, type Problem } from '@shared/api/problem'
import { ORDER_LIMITS } from '@shared/constants/limits'
import { formatDateTime } from '@shared/format/date'
import type { OrderCommentAudience } from '@shared/orders/order_comment'
import {
  choiceNow,
  COMMENT_FILTERS,
  feedOf,
  ofAudience,
  onlyTeam,
  reachesBack,
  readsCommentsEvery,
  withEarlier,
  withNewest,
  withoutWords,
  withWritten,
  type CommentFeed,
  type CommentFilter,
  type OrderComment,
} from '@shared/ui/order_comments'
import { client } from '~/client'
import { useApiMutation } from '~/hooks/use_api_mutation'
import { useIntentKey } from '~/hooks/use_intent_key'
import { useQuietReload } from '~/hooks/use_quiet_reload'
import { useReadingPlace } from '~/hooks/use_reading_place'
import { announce } from '~/lib/announce'
import { apiCall } from '~/lib/api'
import { messageFor, PENDING_BUTTON } from '~/lib/forms'
import { t } from '~/lib/i18n'
import { cn } from '~/lib/utils'
import { useControlSize } from '~/components/forms/control_size'
import { FormFieldError } from '~/components/forms/form_field_error'
import { ProblemAlert } from '~/components/forms/problem_alert'
import { RateLimitNotice } from '~/components/forms/rate_limit_notice'
import { MEMBER_LABEL } from '~/components/seller/member_label'
import { Badge } from '~/components/ui/badge'
import { Button } from '~/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '~/components/ui/select'
import { Textarea } from '~/components/ui/textarea'

/*
 * The comments on an order (docs/08 §2.5 orders row, §4.3 `OrderComments`; 01 FR-SHOP-017; 05 §6.3
 * "Comments"; vendor workspace part V4c): the notes of the shop's team, and what the shop and its
 * courier write to each other about the parcel, in one feed.
 *
 * - One row a comment, oldest first: who (a role, never a name), whom it is for, when, and the
 *   words. A note for the team has a lock and "Only team"; one the courier reads names the courier.
 *   Under one written here for the courier stands how its post went, unless it arrived. The word
 *   that asks the courier to cancel the parcel is said as that request, not as a comment.
 * - The feed scrolls in its own region with the composer under it, so the composer is always at
 *   hand, and it keeps the reader's place (`useReadingPlace`) when a comment comes in or "Load
 *   earlier comments" puts some above.
 * - A filter leaves the team's notes or the courier's comments. It works at once on what is held,
 *   and "Load earlier comments" then asks for that kind alone.
 * - The composer says who will read the comment before it is written: "Only team" is chosen when the
 *   page opens and again after every comment, so nothing goes to the courier that was not chosen for
 *   it, and a choice not sent ends with the parcel it was made for (`choiceNow`). While no courier
 *   has the parcel the other choice is off and says why. The button says what
 *   it does. The page's one filled button is the order's next step, so this one is outlined.
 * - The words follow the rule of the customer's contact (07 §5.2). Where it holds them back the rows
 *   stay, one line says why, and there is nothing to write either.
 * - The page asks for the newest comments by itself (`readsCommentsEvery`), which is not the
 *   member's activity (`useQuietReload`). `comments` then changes and joins the feed.
 *
 * The caller keys it by the order.
 */
export type OrderCommentsProp = {
  items: OrderComment[]
  meta: {
    limit: number
    next_cursor: string | null
    words_hidden: boolean
    shared_with: string | null
  }
}

const EARLIER_AT_ONCE = 50
const KNOWN_FIELDS = new Set(['body'])

const FILTER_LABEL: Record<CommentFilter, Parameters<typeof t>[0]> = {
  all: 'seller.order.comments.filter_all',
  team: 'seller.order.comments.filter_team',
  courier: 'seller.order.comments.filter_courier',
}

const POSTING_LABEL: Record<
  Exclude<OrderComment['posting'], null | 'posted'>,
  Parameters<typeof t>[0]
> = {
  pending: 'seller.order.comments.posting_pending',
  unknown: 'seller.order.comments.posting_unknown',
  failed: 'seller.order.comments.posting_failed',
}

const courierOf = (name: string | null) => name ?? t('seller.order.comments.the_courier')

function authorOf({ author, kind, courier_name: courier }: OrderComment) {
  // Asked with "Cancel booking" or in the courier's portal; its list does not say which.
  if (kind === 'cancellation_request') return t('seller.order.comments.by_shop')
  if (author.type === 'courier') return courierOf(courier)
  // Written in the courier's own portal, which does not say by whom.
  if (author.role === null) {
    return t('seller.order.comments.by_portal', { courier: courierOf(courier) })
  }
  return Object.hasOwn(MEMBER_LABEL, author.role)
    ? t(MEMBER_LABEL[author.role])
    : t('seller.member.former')
}

function AudienceBadge({ comment }: { comment: OrderComment }) {
  if (comment.audience === 'team') {
    return (
      <Badge variant="outline" className="border-note bg-note-subtle text-foreground">
        <LockIcon aria-hidden="true" className="text-note" />
        {t('seller.order.comments.only_team')}
      </Badge>
    )
  }
  return (
    <Badge variant="outline" className="h-auto min-h-5 shrink whitespace-normal">
      <TruckIcon aria-hidden="true" />
      {t('seller.order.comments.with_courier', { courier: courierOf(comment.courier_name) })}
    </Badge>
  )
}

function CommentRow({ comment }: { comment: OrderComment }) {
  const { author, posting } = comment
  const Icon = author.type === 'courier' ? TruckIcon : UserIcon
  return (
    <li className="flex gap-3 py-3">
      <span
        aria-hidden="true"
        className="bg-muted flex size-8 shrink-0 items-center justify-center rounded-full"
      >
        <Icon className="size-4" />
      </span>
      <div className="min-w-0 flex-1 space-y-1 text-sm">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-medium break-words">{authorOf(comment)}</span>
          <AudienceBadge comment={comment} />
          <time dateTime={comment.written_at} className="text-muted-foreground text-xs">
            {formatDateTime(comment.written_at)}
          </time>
        </p>
        {comment.kind === 'cancellation_request' ? (
          <p>
            {t('seller.order.comments.asked_to_cancel', {
              courier: courierOf(comment.courier_name),
            })}
          </p>
        ) : (
          comment.body !== null && <p className="break-words whitespace-pre-wrap">{comment.body}</p>
        )}
        {posting !== null && posting !== 'posted' && (
          <p className={cn('text-xs', posting === 'pending' && 'text-muted-foreground')}>
            {t(POSTING_LABEL[posting], { courier: courierOf(comment.courier_name) })}
          </p>
        )}
      </div>
    </li>
  )
}

type Loading = 'idle' | 'loading' | 'failed'

function Feed({
  feed,
  loading,
  onEarlier,
}: {
  feed: CommentFeed
  loading: Loading
  // Whether that was the last of them.
  onEarlier: () => Promise<boolean>
}) {
  const last = feed.items.at(-1)
  const { region, onScroll } = useReadingPlace({
    oldest: feed.items[0]?.id,
    newest: last?.id,
    mine: last?.author.role === 'you',
  })

  async function loadEarlier(button: HTMLButtonElement) {
    const wasLast = await onEarlier()
    // The button goes with the last of them; whoever pressed it goes on in the feed.
    if (wasLast && document.activeElement === button) {
      region.current?.focus({ preventScroll: true })
    }
  }

  return (
    <div
      ref={region}
      role="log"
      aria-label={t('seller.order.comments.feed_label')}
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrolling region is keyboard-focusable (docs/08 §6.3)
      tabIndex={0}
      onScroll={onScroll}
      className="focus-visible:outline-ring -mx-4 max-h-[26rem] overflow-y-auto border-y px-4 focus-visible:outline-2 focus-visible:-outline-offset-2"
    >
      {feed.earlier !== null && (
        <div className="flex justify-center border-b py-2">
          <Button
            type="button"
            variant="ghost"
            // Not `disabled`: it keeps the focus while they load (08 §7.1).
            className={cn('min-h-11 md:min-h-8', PENDING_BUTTON)}
            aria-disabled={loading === 'loading' || undefined}
            onClick={(event) => {
              if (loading !== 'loading') void loadEarlier(event.currentTarget)
            }}
          >
            {loading === 'failed'
              ? t('seller.order.comments.earlier_failed')
              : t('seller.order.comments.earlier')}
          </Button>
        </div>
      )}
      {feed.items.length === 0 ? (
        <p className="text-muted-foreground py-6 text-center text-sm">
          {t('seller.order.comments.none_of_kind')}
        </p>
      ) : (
        <ul className="divide-y">
          {feed.items.map((comment) => (
            <CommentRow key={comment.id} comment={comment} />
          ))}
        </ul>
      )}
    </div>
  )
}

function AudienceChoice({
  audience,
  sharedWith,
  onChange,
}: {
  audience: OrderCommentAudience
  sharedWith: string | null
  onChange: (audience: OrderCommentAudience) => void
}) {
  const id = useId()
  const pill =
    'flex min-h-11 items-center gap-2 rounded-md border px-3 text-sm has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring md:min-h-9'
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">{t('seller.order.comments.who')}</legend>
      <div className="flex flex-wrap gap-2">
        <label className={cn(pill, 'has-checked:border-note has-checked:bg-note-subtle')}>
          <input
            type="radio"
            name={`${id}-audience`}
            checked={audience === 'team'}
            onChange={() => onChange('team')}
            className="accent-foreground size-4 outline-none"
          />
          <LockIcon aria-hidden="true" className="text-note size-4" />
          {t('seller.order.comments.only_team')}
        </label>
        <label
          className={cn(
            pill,
            'has-checked:border-foreground has-checked:bg-muted',
            sharedWith === null && 'text-muted-foreground'
          )}
        >
          <input
            type="radio"
            name={`${id}-audience`}
            checked={audience === 'courier'}
            disabled={sharedWith === null}
            aria-describedby={sharedWith === null ? `${id}-why` : undefined}
            onChange={() => onChange('courier')}
            className="accent-foreground size-4 outline-none"
          />
          <UsersIcon aria-hidden="true" className="size-4" />
          {sharedWith === null
            ? t('seller.order.comments.team_and_a_courier')
            : t('seller.order.comments.team_and_courier', { courier: sharedWith })}
        </label>
      </div>
      {sharedWith === null && (
        <p id={`${id}-why`} className="text-muted-foreground text-xs">
          {t('seller.order.comments.no_courier')}
        </p>
      )}
    </fieldset>
  )
}

function Composer({
  shopSlug,
  number,
  sharedWith,
  onWritten,
  onOutOfDate,
}: {
  shopSlug: string
  number: string
  sharedWith: string | null
  onWritten: (comment: OrderComment) => void
  onOutOfDate: () => void
}) {
  const id = useId()
  const field = useRef<HTMLTextAreaElement>(null)
  const size = useControlSize()
  const mutation = useApiMutation()
  const intent = useIntentKey<{ audience: OrderCommentAudience; body: string }>()
  const [text, setText] = useState('')
  const [choice, setChoice] = useState(() => onlyTeam(sharedWith))
  const [errors, setErrors] = useState<string[]>([])
  const [problem, setProblem] = useState<Problem | null>(null)
  const [offline, setOffline] = useState(false)
  // Kept as soon as the parcel's courier changes, so the choice does not come back with the next one.
  const current = choiceNow(choice, sharedWith)
  if (current.sharedWith !== choice.sharedWith) setChoice(current)
  const { audience } = current

  function clearFailure() {
    setErrors([])
    setProblem(null)
    setOffline(false)
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (mutation.pending) return
    clearFailure()
    const body = text.trim()
    if (body === '') {
      setErrors([t('seller.order.comments.empty')])
      field.current?.focus()
      return
    }
    const values = { audience, body }
    const key = intent.for(values)
    const outcome = await mutation.run(() =>
      client.request('addShopOrderComment', {
        params: { shopSlug, shopOrderNumber: number },
        body: values,
        headers: { 'Idempotency-Key': key },
        timeout: 30_000,
      })
    )
    if (outcome === null) return
    if (outcome.ok) {
      intent.reset()
      const { id: commentId, posting, written_at: writtenAt } = outcome.data.data
      onWritten({
        id: commentId,
        audience,
        kind: 'comment',
        author: { type: 'shop', role: 'you' },
        courier_name: audience === 'courier' ? sharedWith : null,
        body,
        posting,
        written_at: writtenAt,
      })
      // The field stays open while it is sent: what was typed since is the next comment's.
      setText((now) => (now === text ? '' : now))
      setChoice(onlyTeam(sharedWith))
      announce(t('seller.order.comments.added'))
      field.current?.focus()
      return
    }
    // It may have been written: the key stays with these words, so another press writes it once.
    if ('offline' in outcome) {
      setOffline(true)
      return
    }
    const found = outcome.problem
    if (found.code === 'RATE_LIMITED') return
    if (found.code === 'INVALID_STATE_TRANSITION') {
      setErrors([t('seller.order.comments.courier_gone')])
      setChoice(onlyTeam(sharedWith))
      onOutOfDate()
      return
    }
    const { fields, formLevel } = splitServerErrors(found, KNOWN_FIELDS, messageFor)
    const onWords = fields.get('body') ?? []
    if (onWords.length > 0 && formLevel.length === 0) {
      setErrors(onWords)
      field.current?.focus()
    } else setProblem(found)
  }

  const help =
    audience === 'courier' && sharedWith !== null
      ? t('seller.order.comments.visible_to', { courier: sharedWith })
      : sharedWith === null
        ? t('seller.order.comments.hidden')
        : t('seller.order.comments.hidden_from', { courier: sharedWith })
  const HelpIcon = audience === 'courier' ? UsersIcon : LockIcon
  const describedBy = [`${id}-help`, errors.length > 0 ? `${id}-error` : null]
    .filter(Boolean)
    .join(' ')

  return (
    // `noValidate`: an empty comment is said in the page's own words.
    <form noValidate className="space-y-3" onSubmit={(event) => void submit(event)}>
      <AudienceChoice
        audience={audience}
        sharedWith={sharedWith}
        onChange={(next) => {
          clearFailure()
          setChoice({ audience: next, sharedWith })
        }}
      />
      <div className="space-y-2">
        <label htmlFor={`${id}-text`} className="sr-only">
          {audience === 'courier' && sharedWith !== null
            ? t('seller.order.comments.shared_label', { courier: sharedWith })
            : t('seller.order.comments.note_label')}
        </label>
        <Textarea
          ref={field}
          id={`${id}-text`}
          value={text}
          maxLength={ORDER_LIMITS.comment}
          placeholder={
            audience === 'courier' && sharedWith !== null
              ? t('seller.order.comments.shared_placeholder', { courier: sharedWith })
              : t('seller.order.comments.note_placeholder')
          }
          aria-invalid={errors.length > 0 || undefined}
          aria-describedby={describedBy}
          className={cn('max-h-48', size.text)}
          onChange={(event) => setText(event.target.value)}
        />
        <FormFieldError id={`${id}-error`} messages={errors} />
      </div>
      <ProblemAlert problem={problem} offline={offline} entity="shop_order" />
      <RateLimitNotice seconds={mutation.retryIn} />
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p
          id={`${id}-help`}
          className="text-muted-foreground flex min-w-0 items-center gap-1.5 text-sm"
        >
          <HelpIcon aria-hidden="true" className="size-4 shrink-0" />
          <span>{help}</span>
        </p>
        <Button
          type="submit"
          variant="outline"
          className={cn('h-auto min-h-11 whitespace-normal md:min-h-9', PENDING_BUTTON)}
          aria-disabled={mutation.pending || mutation.retryIn > 0 || undefined}
        >
          {audience === 'courier' && sharedWith !== null
            ? t('seller.order.comments.post_to', { courier: sharedWith })
            : t('seller.order.comments.add_note')}
        </Button>
      </div>
    </form>
  )
}

export function OrderComments({
  shopSlug,
  number,
  comments,
  roleMasked,
  canWrite,
}: {
  shopSlug: string
  number: string
  // The newest comments, newest first, as `listShopOrderComments` answers them.
  comments: OrderCommentsProp
  // The member's role never sees the customer's contact, nor these words.
  roleMasked: boolean
  // The caller may process orders and the shop's status lets them.
  canWrite: boolean
}) {
  const heading = useId()
  const size = useControlSize()
  const { items, meta } = comments
  const [seen, setSeen] = useState(comments)
  const [all, setAll] = useState(() => feedOf({ items, next_cursor: meta.next_cursor }))
  // What "Load earlier comments" brought under each filter.
  const [held, setHeld] = useState<Partial<Record<OrderCommentAudience, CommentFeed>>>({})
  const [filter, setFilter] = useState<CommentFilter>('all')
  const [loading, setLoading] = useState<Loading>('idle')
  // Read again: joined as the props arrive, so no render shows the feed without it.
  if (seen !== comments) {
    setSeen(comments)
    const page = { items, next_cursor: meta.next_cursor }
    // Once the words are held back, none that were read before stay on the page either.
    const joins = !meta.words_hidden && reachesBack(all, page)
    setAll(joins ? withNewest(all, page) : feedOf(page))
    if (!joins) setHeld({})
  }
  const { readAgain } = useQuietReload(['comments'], readsCommentsEvery(all), () => {})
  const read = filter === 'all' ? all : ofAudience(all, held[filter], filter)
  const feed = meta.words_hidden ? withoutWords(read) : read

  function choose(next: CommentFilter) {
    setLoading('idle')
    setFilter(next)
  }

  async function loadEarlier(): Promise<boolean> {
    if (feed.earlier === null) return true
    const { cursor } = feed.earlier
    setLoading('loading')
    // The generated type leaves the query out, since the controller reads it itself.
    const args = {
      params: { shopSlug, shopOrderNumber: number },
      query: {
        limit: EARLIER_AT_ONCE,
        ...(filter === 'all' ? {} : { audience: filter }),
        ...(cursor === null ? {} : { cursor }),
      },
      timeout: 15_000,
    }
    const outcome = await apiCall(() => client.request('listShopOrderComments', args))
    if (!outcome.ok) {
      setLoading('failed')
      return false
    }
    const { data, meta: answered } = outcome.data
    const page = { items: data as OrderComment[], next_cursor: answered.next_cursor }
    if (filter === 'all') setAll((now) => withEarlier(now, page))
    else setHeld((now) => ({ ...now, [filter]: withEarlier(now[filter] ?? feed, page) }))
    setLoading('idle')
    announce(t('seller.order.comments.earlier_loaded'))
    return page.next_cursor === null
  }

  const isEmpty = all.items.length === 0
  const writes = canWrite && !meta.words_hidden
  return (
    <section aria-labelledby={heading} className="bg-card space-y-4 rounded-md border p-4">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h2 id={heading} className="font-heading text-base leading-snug font-medium">
          {t('seller.order.comments.heading')}
        </h2>
        {!isEmpty && (
          <Select value={filter} onValueChange={(next) => choose(next as CommentFilter)}>
            <SelectTrigger aria-label={t('seller.order.comments.filter')} className={size.trigger}>
              <SelectValue />
            </SelectTrigger>
            {/* No animation: a closing list's layer would catch the next outside click. */}
            <SelectContent className="animate-none!">
              {COMMENT_FILTERS.map((value) => (
                <SelectItem key={value} value={value}>
                  {t(FILTER_LABEL[value])}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </div>
      {meta.words_hidden && !isEmpty && (
        <p className="text-muted-foreground text-sm">
          {roleMasked
            ? t('seller.order.comments.hidden_role')
            : t('seller.order.comments.hidden_window')}
        </p>
      )}
      {isEmpty ? (
        <p className="text-muted-foreground text-sm">{t('seller.order.comments.none')}</p>
      ) : (
        // Each filter opens at its newest comment.
        <Feed key={filter} feed={feed} loading={loading} onEarlier={loadEarlier} />
      )}
      {writes && (
        <Composer
          shopSlug={shopSlug}
          number={number}
          sharedWith={meta.shared_with}
          onWritten={(comment) => {
            setAll((now) => withWritten(now, comment))
            // What was just written is always in view.
            if (filter !== 'all' && filter !== comment.audience) choose('all')
          }}
          onOutOfDate={readAgain}
        />
      )}
    </section>
  )
}
