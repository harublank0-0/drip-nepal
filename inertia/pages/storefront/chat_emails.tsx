import { Head } from '@inertiajs/react'
import type { InertiaProps } from '~/types'
import { PageSeo } from '~/components/seo/page_seo'

/*
 * `/messages/emails/{token}` (docs/08 §2.2, §3.1 "The pages of chat's emails"; chat part C4),
 * `storefront/chat_emails`: the page of the stop link in a reply email. It prints only its state
 * for now: the words and the button of docs/08 §3.1 are not built yet.
 */
type Props = InertiaProps<{
  state: 'known' | 'not_open'
  side: 'customer' | 'shop' | null
  shop_name: string | null
  stopped: boolean
  seo: { canonical: string }
}>

export default function ChatEmailsPage({ state, seo }: Props) {
  return (
    <>
      <Head title={state} />
      <PageSeo canonical={seo.canonical} noindex />
      {/* The address holds the link's token: no referrer, as the server header says. */}
      <Head>
        <meta name="referrer" content="no-referrer" />
      </Head>
      <div className="mx-auto max-w-md py-4">
        <h1
          tabIndex={-1}
          className="font-display text-4xl leading-tight font-semibold break-words outline-none md:text-5xl"
        >
          {state}
        </h1>
      </div>
    </>
  )
}
