import { Head } from '@inertiajs/react'
import type { InertiaProps } from '~/types'
import { PageSeo } from '~/components/seo/page_seo'

/*
 * `/messages/open/{token}` (docs/08 §2.2, §3.1 "The pages of chat's emails"; chat part C4),
 * `storefront/chat_link`: the page of the link in an email about an answer. It prints only its
 * state for now: the words and the button of docs/08 §3.1 are not built yet.
 */
type Props = InertiaProps<{
  state: 'ready' | 'sign_in' | 'other_account' | 'paused' | 'not_open'
  shop_name: string | null
  seo: { canonical: string }
}>

export default function ChatLinkPage({ state, seo }: Props) {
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
