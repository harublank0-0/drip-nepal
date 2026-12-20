/* eslint-disable react/no-unknown-property -- Inertia's <Head> replaces tags by their head-key */
import { Head, usePage } from '@inertiajs/react'
import { minorToRupeesText } from '@shared/format/money'
import { pageCanonical } from '@shared/ui/page_canonical'
import type { Data } from '@generated/data'

const DEFAULT_DESCRIPTION =
  'Fashion from local shops across Nepal. Order online and pay cash on delivery.'

type SocialMetaProps = {
  title?: string
  description?: string
  /* A path on this site or a full URL. */
  image?: string | null
  type?: 'website' | 'product'
  /* Price in paisa, for product pages. */
  priceMinor?: number
}

/*
 * The page description and the preview WhatsApp, Facebook and Messenger
 * show for a shared link. Tags carry a head-key, so a page's own tags
 * replace the defaults from the root layout. `og:url` is the page's
 * canonical address (`seo.canonical`) and is left out of a page that has
 * none: the page's own address may hold a token, which phones and apps
 * take from this tag when a page is shared (docs/07 §3.8; T-CAT-006).
 */
export function SocialMeta({
  title = 'Drip Nepal',
  description = DEFAULT_DESCRIPTION,
  image,
  type = 'website',
  priceMinor,
}: SocialMetaProps) {
  const { props } = usePage<Data.SharedProps>()
  const canonical = pageCanonical(props)
  const absolute = (path: string) => (/^https?:\/\//.test(path) ? path : `${props.appUrl}${path}`)
  const imageUrl = absolute(image ?? '/og-image.jpg')
  const text = description.length > 200 ? `${description.slice(0, 197).trimEnd()}…` : description

  return (
    <Head>
      <meta head-key="description" name="description" content={text} />
      <meta head-key="og:site_name" property="og:site_name" content="Drip Nepal" />
      <meta head-key="og:type" property="og:type" content={type} />
      <meta head-key="og:title" property="og:title" content={title} />
      <meta head-key="og:description" property="og:description" content={text} />
      {canonical !== null && (
        <meta head-key="og:url" property="og:url" content={absolute(canonical)} />
      )}
      <meta head-key="og:image" property="og:image" content={imageUrl} />
      <meta head-key="twitter:card" name="twitter:card" content="summary_large_image" />
      {priceMinor !== undefined && (
        <meta
          head-key="product:price:amount"
          property="product:price:amount"
          content={minorToRupeesText(priceMinor)}
        />
      )}
      {priceMinor !== undefined && (
        <meta head-key="product:price:currency" property="product:price:currency" content="NPR" />
      )}
    </Head>
  )
}
