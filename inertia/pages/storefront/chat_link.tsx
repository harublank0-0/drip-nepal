import { useEffect, useRef, useState } from 'react'
import { Head, router, usePage } from '@inertiajs/react'
import { Link } from '@adonisjs/inertia/react'
import { guestPress } from '@shared/ui/guest_chat'
import { afterVisit, linkShows, openShows, tokenOf, type LinkState } from '@shared/ui/chat_link'
import type { InertiaProps } from '~/types'
import { client } from '~/client'
import { announce } from '~/lib/announce'
import { t } from '~/lib/chat_text'
import { forgetChatToOpen, openNext } from '~/lib/chat_to_open'
import { PENDING_BUTTON, TOUCH_BUTTON } from '~/lib/forms'
import { pressIo } from '~/lib/guest_press'
import { useApiMutation } from '~/hooks/use_api_mutation'
import { useHydrated } from '~/hooks/use_hydrated'
import { RateLimitNotice } from '~/components/forms/rate_limit_notice'
import { Button } from '~/components/ui/button'
import { FailureAlert } from '~/components/chat/failure_alert'
import { PageSeo } from '~/components/seo/page_seo'

/*
 * `/messages/open/{token}` (docs/08 §2.2, §3.1 "The pages of chat's emails"; docs/09 §13.12 rule
 * 14; 02 J-21 step 9, J-22 step 10; chat part C4; T-UI-076), `storefront/chat_link`: the page of
 * the link in an email about an answer, server-rendered in the storefront layout. A mail program
 * may open a link by itself, so the page changes nothing until its one button is pressed; its text
 * is there before the script has loaded, and the button waits for it (`useHydrated`).
 *
 * The token is no prop: it is read from the page's own address, as `/verify-email` does, and only
 * the press sends it (`openChatLink`, through `guestPress`, so a browser without a cookie and a
 * page left open are sent once more, and two refusals say that cookies are blocked). On the 200 the
 * conversation's ID is kept in memory (`openNext`) and the page visits `/messages` with `replace`,
 * which takes the token out of the address and the tab's history; the list there opens the chat.
 * Neither the ID nor the token is ever in an address, a storage or a `return_to`, and the chat
 * window never opens on this page, whose address its sign-in link would carry.
 *
 * What a refused press shows is `openShows`: a notice above the button for cookies, a paused chat
 * and no answer (`role="alert"`, read out when it comes), the button's own wait for a 429, and for
 * a 404 the page reads its own state once more and says that the link does not open a chat any
 * more when it still says `ready`. That read, like the visit, drops an answer that is an error or
 * no answer at all (`onHttpException`, `onNetworkError`), as the list's reads do, so no error page
 * takes this page's place. What the end of the visit does is `afterVisit`: the reader's own next
 * visit says nothing, a visit that did not come to `/messages` is a notice and a button that works
 * again, and the chat to open is forgotten in both, and when the next visit starts after a visit
 * that did come, in case the list was never drawn. One press runs at a time, from the click to the
 * end of the visit, and the button keeps the focus (`aria-disabled`, not `disabled`). When the
 * state changes under a reader, so that the pressed button is gone, the heading takes the focus
 * and the new words are announced once, politely.
 */
type Props = InertiaProps<{
  state: LinkState
  shop_name: string | null
  seo: { canonical: string }
}>

const WRITE_TIMEOUT_MS = 30_000

// What a press that did not open the chat says above the button (`openShows`; `wait` is the button's own).
type Notice = 'cookies' | 'paused' | 'failed'

const NOTICE_TEXT: Record<Notice, () => string> = {
  cookies: () => t('chat.guest.cookies'),
  paused: () => t('chat.composer.paused'),
  failed: () => t('chat.code.failed'),
}

const WAIT_ID = 'chat-link-wait'

function headingOf(state: LinkState, shop: string): string {
  return state === 'not_open' ? t('chat.link.not_open_heading') : t('chat.link.heading', { shop })
}

// What each state says under its heading.
function bodyOf(state: LinkState, shop: string): string {
  switch (state) {
    case 'ready':
      return t('chat.link.ready', { shop })
    case 'sign_in':
      return t('chat.link.sign_in_body')
    case 'other_account':
      return t('chat.link.other_account')
    case 'paused':
      return t('chat.composer.paused')
    case 'not_open':
      return t('chat.link.not_open')
  }
}

export default function ChatLinkPage({ state, shop_name: shopName, user, seo }: Props) {
  const { url } = usePage()
  const token = tokenOf(url, 'open')
  const hydrated = useHydrated()
  const mutation = useApiMutation({ signInOnUnauthenticated: false })
  const [working, setWorking] = useState(false)
  const [notice, setNotice] = useState<Notice | null>(null)
  // A 404 to the press, after which the page has read its own state again.
  const [refused, setRefused] = useState(false)
  // One press at a time: from the click to the end of the visit or of the read.
  const busy = useRef(false)
  const mounted = useRef(false)
  const heading = useRef<HTMLHeadingElement>(null)

  const shop = shopName ?? ''
  const shown = linkShows({ state, shopName, signedIn: user !== null, refused })

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  // The state changed under the reader (the press found the link gone, or the chat in an account):
  // the pressed button has gone, so the heading takes the focus, and the new words are read out.
  const lastShown = useRef(shown.state)
  useEffect(() => {
    if (lastShown.current === shown.state) return
    lastShown.current = shown.state
    heading.current?.focus()
    announce(bodyOf(shown.state, shop))
  }, [shown.state, shop])

  function readAgain() {
    router.reload({
      // An error page or no answer is not this page's new state: the 404 stands as it is read.
      onHttpException: () => false,
      onNetworkError: () => false,
      onFinish: (visit) => {
        if (!mounted.current) return
        // A read that the reader's own visit cut short has said nothing about the link.
        if (!visit.cancelled && !visit.interrupted) setRefused(true)
        busy.current = false
        setWorking(false)
      },
    })
  }

  async function open() {
    if (!hydrated || busy.current || mutation.retryIn > 0) return
    busy.current = true
    setWorking(true)
    setNotice(null)
    // An address with no token that this page can read: the press failed, and says so.
    if (token === null) {
      busy.current = false
      setWorking(false)
      setNotice('failed')
      return
    }
    const pressed = guestPress({
      call: 'open_link',
      send: () => client.request('openChatLink', { body: { token }, timeout: WRITE_TIMEOUT_MS }),
      io: pressIo(undefined, () => !mounted.current),
    })
    const outcome = await mutation.run(pressed.run)
    if (!mounted.current) return
    if (outcome === null) {
      busy.current = false
      setWorking(false)
      return
    }
    if (outcome.ok) {
      // In memory only, before the visit: the list of `/messages` takes it once it has rendered.
      openNext(outcome.data.data.conversation_id)
      router.visit('/messages', {
        replace: true,
        // A page that is refused or no answer leaves the reader here, with the notice below.
        onHttpException: () => false,
        onNetworkError: () => false,
        onFinish: (visit) => {
          const came = afterVisit({
            end: visit,
            path: window.location.pathname,
            forgetChatToOpen,
            afterNextVisit: (forget) => {
              const off = router.on('start', () => {
                off()
                forget()
              })
            },
          })
          // On the list's page, this page is gone; the list has the chat to open.
          if (came === 'listed' || !mounted.current) return
          busy.current = false
          setWorking(false)
          if (came === 'failed') setNotice('failed')
        },
      })
      return
    }
    const shows = openShows(
      'offline' in outcome ? 'offline' : outcome.problem,
      pressed.trail.cookies
    )
    if (shows === 'read_again') {
      readAgain()
      return
    }
    // `wait` is the button's own time (`useApiMutation`).
    if (shows !== 'wait') setNotice(shows)
    busy.current = false
    setWorking(false)
  }

  const waiting = mutation.retryIn > 0
  return (
    <>
      <Head title={t('chat.link.title')}>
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
          {headingOf(shown.state, shop)}
        </h1>
        {shown.state === 'ready' ? (
          <>
            <div className="space-y-2 [overflow-wrap:anywhere]">
              <p>{bodyOf('ready', shop)}</p>
              {shown.only ? <p>{t('chat.link.only')}</p> : null}
            </div>
            {notice === null ? null : <FailureAlert message={NOTICE_TEXT[notice]()} />}
            <div className="space-y-2">
              {/* aria-disabled, not disabled, while it waits: it keeps the focus (08 §7.1). */}
              <Button
                type="button"
                className={`${TOUCH_BUTTON} w-full sm:w-auto ${PENDING_BUTTON}`}
                aria-disabled={!hydrated || working || waiting || undefined}
                aria-describedby={waiting ? WAIT_ID : undefined}
                onClick={() => void open()}
              >
                {working ? t('chat.link.opening') : t('chat.link.open')}
              </Button>
              <RateLimitNotice id={WAIT_ID} seconds={mutation.retryIn} />
            </div>
          </>
        ) : (
          <>
            <p className="[overflow-wrap:anywhere]">{bodyOf(shown.state, shop)}</p>
            {shown.state === 'sign_in' ? (
              <Button asChild className={`${TOUCH_BUTTON} w-full sm:w-auto`}>
                {/* The link's token is never part of `return_to`. */}
                <Link href={`/login?return_to=${encodeURIComponent('/messages')}`}>
                  {t('chat.guest.sign_in')}
                </Link>
              </Button>
            ) : null}
            {shown.state === 'not_open' ? (
              <Button asChild className={`${TOUCH_BUTTON} w-full sm:w-auto`}>
                <Link href="/messages">{t('chat.link.messages')}</Link>
              </Button>
            ) : null}
          </>
        )}
      </div>
    </>
  )
}
