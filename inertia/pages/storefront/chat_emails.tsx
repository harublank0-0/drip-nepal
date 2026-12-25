import { useEffect, useRef, useState } from 'react'
import { Head, router, usePage } from '@inertiajs/react'
import { emailsShows, stopShows, tokenOf } from '@shared/ui/chat_link'
import { guestPress } from '@shared/ui/guest_chat'
import type { InertiaProps } from '~/types'
import { client } from '~/client'
import { announce } from '~/lib/announce'
import { t } from '~/lib/chat_text'
import { PENDING_BUTTON, TOUCH_BUTTON } from '~/lib/forms'
import { pressIo } from '~/lib/guest_press'
import { useApiMutation } from '~/hooks/use_api_mutation'
import { useHydrated } from '~/hooks/use_hydrated'
import { RateLimitNotice } from '~/components/forms/rate_limit_notice'
import { Button } from '~/components/ui/button'
import { FailureAlert } from '~/components/chat/failure_alert'
import { PageSeo } from '~/components/seo/page_seo'

/*
 * `/messages/emails/{token}` (docs/08 §2.2, §3.1 "The pages of chat's emails"; docs/06 §13.8
 * "Stopping the emails"; 02 J-21 step 9, J-22 step 10; chat part C4; T-UI-076),
 * `storefront/chat_emails`: the page of the stop link in a reply email, server-rendered in the
 * storefront layout. It says whether the emails go and has one button that stops them or turns
 * them back on (`setChatEmails`); nothing changes before the press, and the text is there before
 * the script has loaded, the button waiting for it (`useHydrated`). The token is read from the
 * page's own address, since it is no prop, and only the press sends it. A page left open longer
 * than its session lives answers the press with a stale-page 403: the press goes once more after
 * one read of the list, as every guest's write does (`guestPress`, call `send`, so a 401 is its own
 * answer and no cookie is asked for), because an unsubscribe link must not fail for that.
 *
 * It works for anyone, signed in as anybody or not, and while chat is off. After the answer the
 * sentence follows it and is announced once, politely (`announce`), and the focus stays on the
 * button, which keeps its place and changes its words; the answer is also written into the page's
 * props in the tab's history (`replaceProp`), so that the browser's Back never brings back a
 * sentence that was true before the press. A 404 (the link, or its chat or shop, is gone) says that
 * the link does not work any more and takes the button away, so the heading takes the focus and
 * the words are announced. Any other refusal is a notice above the button (`role="alert"`), and a
 * 429 is the button's own wait (`useApiMutation`). The press is made once at a time.
 */
type Props = InertiaProps<{
  state: 'known' | 'not_open'
  side: 'customer' | 'shop' | null
  shop_name: string | null
  stopped: boolean
  seo: { canonical: string }
}>

const WRITE_TIMEOUT_MS = 30_000

const WAIT_ID = 'chat-emails-wait'

type Side = 'customer' | 'shop'

function headingOf(side: Side, shop: string): string {
  return side === 'customer'
    ? t('chat.emails.heading_customer', { shop })
    : t('chat.emails.heading_shop', { shop })
}

// What is on now, or what the answer made of it.
function sentenceOf(side: Side, stopped: boolean, shop: string): string {
  if (side === 'customer') {
    return stopped ? t('chat.emails.off_customer') : t('chat.emails.on_customer', { shop })
  }
  return stopped ? t('chat.emails.off_shop') : t('chat.emails.on_shop')
}

function buttonOf(side: Side, stopped: boolean): string {
  if (stopped) return t('chat.emails.start')
  return side === 'customer' ? t('chat.emails.stop_customer') : t('chat.emails.stop_shop')
}

export default function ChatEmailsPage({
  state,
  side,
  shop_name: shopName,
  stopped: stoppedNow,
  seo,
}: Props) {
  const { url } = usePage()
  const token = tokenOf(url, 'emails')
  const hydrated = useHydrated()
  const mutation = useApiMutation({ signInOnUnauthenticated: false })
  // What the page says is on: the props to begin with, then each answer.
  const [stopped, setStopped] = useState(stoppedNow)
  const [failed, setFailed] = useState(false)
  // A 404 to the press.
  const [refused, setRefused] = useState(false)
  const mounted = useRef(false)
  const heading = useRef<HTMLHeadingElement>(null)

  const shown = emailsShows({ state, side, shopName, refused })

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  // The press found the link gone: the button the reader pressed is gone, so the heading takes the
  // focus and the words are read out. The page that is first drawn moves no focus.
  const wasKnown = useRef(shown.state === 'known')
  useEffect(() => {
    if (!wasKnown.current || shown.state !== 'not_open') return
    wasKnown.current = false
    heading.current?.focus()
    announce(t('chat.emails.not_open'))
  }, [shown.state])

  async function change() {
    if (shown.state !== 'known' || !hydrated || mutation.retryIn > 0) return
    setFailed(false)
    // An address with no token that this page can read: the press failed, and says so.
    if (token === null) {
      setFailed(true)
      return
    }
    // What is asked is fixed before the press, so that the press sent again asks the same.
    const wanted = !stopped
    const pressed = guestPress({
      call: 'send',
      send: () =>
        client.request('setChatEmails', {
          body: { token, stopped: wanted },
          timeout: WRITE_TIMEOUT_MS,
        }),
      io: pressIo(undefined, () => !mounted.current),
    })
    const outcome = await mutation.run(pressed.run)
    if (outcome === null || !mounted.current) return
    if (outcome.ok) {
      const next = outcome.data.data.stopped
      setStopped(next)
      // The history entry holds the page as it was drawn: it follows the answer, so Back is true.
      router.replaceProp('stopped', next)
      announce(sentenceOf(shown.side, next, shown.shopName))
      return
    }
    // `wait` shows nothing here: it is the button's own time (`useApiMutation`).
    const shows = stopShows('offline' in outcome ? 'offline' : outcome.problem)
    if (shows === 'not_open') setRefused(true)
    if (shows === 'failed') setFailed(true)
  }

  const waiting = mutation.retryIn > 0
  return (
    <>
      <Head title={t('chat.emails.title')}>
        {/* The address holds the link's token: no referrer, as the server header says. */}
        <meta name="referrer" content="no-referrer" />
      </Head>
      <PageSeo canonical={seo.canonical} noindex />
      <div className="mx-auto max-w-md space-y-6 py-4">
        <h1
          ref={heading}
          tabIndex={-1}
          className="font-display text-3xl leading-tight font-semibold tracking-tight break-words outline-none md:text-4xl"
        >
          {shown.state === 'known' ? headingOf(shown.side, shown.shopName) : t('chat.emails.title')}
        </h1>
        {shown.state === 'known' ? (
          <>
            <p className="[overflow-wrap:anywhere]">
              {sentenceOf(shown.side, stopped, shown.shopName)}
            </p>
            {failed ? <FailureAlert message={t('chat.code.failed')} /> : null}
            <div className="space-y-2">
              {/* aria-disabled, not disabled, while it waits: it keeps the focus (08 §7.1). */}
              <Button
                type="button"
                className={`${TOUCH_BUTTON} w-full sm:w-auto ${PENDING_BUTTON}`}
                aria-disabled={!hydrated || mutation.pending || waiting || undefined}
                aria-describedby={waiting ? WAIT_ID : undefined}
                onClick={() => void change()}
              >
                {mutation.pending ? t('chat.emails.saving') : buttonOf(shown.side, stopped)}
              </Button>
              <RateLimitNotice id={WAIT_ID} seconds={mutation.retryIn} />
            </div>
            <p className="text-muted-foreground text-sm">{t('chat.emails.keep')}</p>
          </>
        ) : (
          <p>{t('chat.emails.not_open')}</p>
        )}
      </div>
    </>
  )
}
