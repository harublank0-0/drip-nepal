import { useEffect, useId, useRef, useState, type RefObject } from 'react'
import { shopCallShows } from '@shared/ui/inbox'
import { client } from '~/client'
import { useApiMutation } from '~/hooks/use_api_mutation'
import { useInboxAnswer } from '~/hooks/use_inbox_answer'
import { announce } from '~/lib/announce'
import { t } from '~/lib/chat_text'
import { PENDING_BUTTON } from '~/lib/forms'
import { cn } from '~/lib/utils'
import { FailureAlert } from '~/components/chat/failure_alert'
import { RateLimitNotice } from '~/components/forms/rate_limit_notice'
import { Button } from '~/components/ui/button'

/*
 * The line of the seller's Messages page while the shop's chat emails are stopped (docs/08 §3.1 "The
 * ⋮ menu, blocks and emails in chat", §4.3 `StoppedEmails`; docs/06 §13.8 "Stopping the emails"; chat
 * part C6), with "Turn emails back on" (`setShopChatEmails` with `stopped` false). The page renders it
 * while its prop `emails_stopped` is true and chat is on. Nothing here stops the emails: that is the
 * link in the email.
 *
 * On the answer the line goes at once, the page's heading takes the focus that the button had, and
 * "Chat emails are on again." is announced; the page's props are read again, and from then on they
 * decide (`useInboxAnswer`), so a member who stops the emails later brings the line back. A refusal
 * stands under the button until the next press; a 429 is the button's own wait.
 */
const WRITE_TIMEOUT_MS = 30_000

export function StoppedEmails({
  shopSlug,
  heading,
  className,
}: {
  shopSlug: string
  // The page's heading.
  heading: RefObject<HTMLElement | null>
  className?: string
}) {
  const mutation = useApiMutation()
  const [startedAgain, showStarted] = useInboxAnswer<true>()
  const [refused, setRefused] = useState<'paused' | 'failed' | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  const waitId = useId()

  const mounted = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const waiting = mutation.retryIn > 0

  async function start() {
    if (mutation.pending || waiting) return
    setRefused(null)
    const outcome = await mutation.run(() =>
      client.request('setShopChatEmails', {
        params: { shopSlug },
        body: { stopped: false },
        timeout: WRITE_TIMEOUT_MS,
      })
    )
    if (outcome === null || !mounted.current) return
    if (outcome.ok) {
      // Safari gives a clicked button no focus, but what is around it: that counts as the button too.
      const active = document.activeElement
      if (active === null || active.contains(button.current)) heading.current?.focus()
      showStarted(true)
      announce(t('chat.inbox.emails_on'))
      return
    }
    const shows = shopCallShows('offline' in outcome ? 'offline' : outcome.problem)
    if (shows === 'paused' || shows === 'failed') setRefused(shows)
  }

  if (startedAgain !== null) return null

  return (
    <div className={cn('bg-card shrink-0 space-y-2 rounded-lg border px-4 py-3', className)}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <p className="min-w-0 text-sm">{t('chat.inbox.emails_stopped')}</p>
        {/* aria-disabled, not disabled, while it waits: it keeps the focus (08 §7.1). */}
        <Button
          ref={button}
          type="button"
          variant="outline"
          aria-disabled={mutation.pending || waiting || undefined}
          aria-describedby={waiting ? waitId : undefined}
          onClick={() => void start()}
          className={cn('min-h-11 px-4', PENDING_BUTTON)}
        >
          {mutation.pending ? t('chat.emails.saving') : t('chat.emails.start')}
        </Button>
      </div>
      {refused === null ? null : (
        <FailureAlert
          message={refused === 'paused' ? t('chat.inbox.paused') : t('chat.code.failed')}
        />
      )}
      <RateLimitNotice id={waitId} seconds={mutation.retryIn} />
    </div>
  )
}
