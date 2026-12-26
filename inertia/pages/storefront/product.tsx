/* eslint-disable react/no-unknown-property -- Inertia's <Head> replaces tags by their head-key */
import { useStorefront } from '~/hooks/use_storefront'
import { storefrontPaths, withVariant } from '@shared/ui/storefront_paths'
import type { SocialValues } from '@shared/ui/social_links'
import { ShopLinks } from '~/components/common/shop_links'
import { useState, type ReactNode } from 'react'
import { Head, router, usePage } from '@inertiajs/react'
import { Link } from '@adonisjs/inertia/react'
import { ChevronDownIcon, ChevronRightIcon } from 'lucide-react'
import { discountPercent, formatNPR } from '@shared/format/money'
import { LOW_STOCK } from '@shared/ui/buy_bar'
import { chatEntryVisible } from '@shared/ui/chat_entry'
import {
  axisStates,
  choose,
  selectedVariant,
  selectionOf,
  type Selection,
} from '@shared/ui/variant_selection'
import type { InertiaProps } from '~/types'
import { announce } from '~/lib/announce'
import { t } from '~/lib/i18n'
import { PageSeo } from '~/components/seo/page_seo'
import { SocialMeta } from '~/components/seo/social_meta'
import { PriceTag } from '~/components/catalog/price_tag'
import { ProductGallery, type GalleryImage } from '~/components/catalog/product_gallery'
import { VariantPicker } from '~/components/catalog/variant_picker'
import { AddToCart, selectPrompt, useAddToCart } from '~/components/catalog/add_to_cart'
import { ServiceSummary } from '~/components/catalog/service_summary'
import { StickyBuyBar } from '~/components/catalog/sticky_buy_bar'
import { StockBadge } from '~/components/catalog/stock_badge'
import { ChatLauncher, type ChatEntry } from '~/components/chat/chat_launcher'

/*
 * The storefront product page `/p/{slug}-{publicId}` (docs/08 §2.2, §3.1,
 * §11.2; 01 FR-CAT-012, FR-SRCH-004, FR-SRCH-005; 02 J-02, AC-J02-02, -03
 * and -07; R1-S part 3d-ii-a). Server-rendered with everything a search
 * engine or a slow phone needs: the breadcrumb of the category path, the
 * images, the brand, title and shop, the price (one amount or the range of
 * the variants, the compare-at price and the saving when every variant has
 * the same), whether anything is in stock, the options offered, the
 * delivery fee and estimate per zone, cash on delivery, the shop's return
 * policy, the description and the FR-CAT-012 details. The controller gives
 * the canonical URL and the JSON-LD `Product`.
 *
 * The variant picker of 08 §11.2 (part 3d-ii-b): what can be chosen comes
 * from the props (`variant_selection.ts`). A full choice shows that
 * variant's price, compare-at price and saving, "Only 2 left" at 3 or
 * fewer, and the colour's first image; it replaces the URL with
 * `?variant={id}` without a request, so Back leaves the product, and
 * clearing a choice drops it. Each choice is announced politely, and so is
 * a secondary choice cleared because the new primary value does not offer
 * it. The server preselects the variant a shared link names when it can be
 * bought, and the page says so when it is sold out.
 *
 * "Add to cart" and its quantity (`AddToCart`, 08 §11.2; R1-S part 4c): the
 * button is `aria-disabled` until every axis is chosen, and a press then moves
 * focus to the first axis without a value and shows "Select a size" under it,
 * with no API call (`prompt`, below); a sold-out product shows the text "Sold
 * out" in its place.
 *
 * Composition (redesign stage 1; 08 §1.1, §6.2): the gallery on the 4:5 plate
 * (a column beside the buy column from `lg`, which stays in view), then the
 * shop, title and price, the options, the stock line of the chosen variant,
 * delivery, payment and returns (`ServiceSummary`, before the button, as 08
 * §1.1 asks), and the quantity and "Add to cart"; on a phone a bar with the
 * price and the button (`StickyBuyBar`) shows while that button is out of view.
 * The description and the details are native disclosures at the foot of the
 * buy column (redesign 2), so the photos have the other column to themselves.
 *
 * Chat (chat part C2; 08 §3.1 "Chat"): while chat is on (the shared `chat.enabled`)
 * a Chat button comes first in the shop's links, even when the shop has none, and on
 * a phone a chat icon comes first in the bar. A product on sale has an `active` shop,
 * so `chatEntryVisible` is told `shopActive: true`; it asks about this product, with its title and
 * first photo (`ChatEntry`).
 */
type Money = { amount_minor: number; currency: string }

type Product = {
  public_id: string
  slug: string
  title: string
  description: string
  categories: { slug: string; name: string }[]
  brand: { slug: string; name: string } | null
  shop: { slug: string; name: string; return_policy: string; social: SocialValues }
  attributes: { code: string; name: string; values: { code: string; label: string }[] }[]
  disclosures: {
    manufacturer_name: string
    is_imported: boolean
    country_of_origin: string | null
    country_of_origin_name: string | null
    warranty_text: string
    care_and_precautions: string
  }
  option_axes: {
    code: string
    name: string
    values: { code: string; label: string; swatch_hex: string | null }[]
  }[]
  variants: {
    id: string
    option_values: Record<string, string>
    price: Money
    compare_at: Money | null
    weight_grams: number | null
    in_stock: boolean
    available_capped: number
  }[]
  media: GalleryImage[]
  delivery: {
    zone_code: string
    zone_name: string
    fee: Money
    est_min_days: number
    est_max_days: number
  }[]
  published_at: string
}

type Props = InertiaProps<{
  product: Product
  selection: { variant_id: string | null; sold_out_variant_id: string | null }
  seo: { canonical: string; json_ld: string }
}>

// A section at the foot of the buy column that opens and closes by itself, without JavaScript.
function Disclosure({
  heading,
  open = false,
  children,
}: {
  heading: string
  open?: boolean
  children: ReactNode
}) {
  return (
    <details open={open} className="group border-b">
      <summary className="focus-visible:outline-ring flex cursor-pointer list-none items-center justify-between rounded-sm py-4 focus-visible:outline-2 focus-visible:outline-offset-2 [&::-webkit-details-marker]:hidden">
        <h2 className="text-base font-semibold">{heading}</h2>
        <ChevronDownIcon
          aria-hidden="true"
          className="text-muted-foreground size-5 group-open:rotate-180"
        />
      </summary>
      <div className="pb-5">{children}</div>
    </details>
  )
}

// The price of every variant, or null when they differ (then the page shows the range only).
function onePrice(product: Product) {
  const [first, ...rest] = product.variants
  const same = rest.every(
    (variant) =>
      variant.price.amount_minor === first.price.amount_minor &&
      (variant.compare_at?.amount_minor ?? null) === (first.compare_at?.amount_minor ?? null)
  )
  return same ? first : null
}

function weightText(product: Product) {
  const grams = product.variants
    .map((variant) => variant.weight_grams)
    .filter((value): value is number => value !== null)
  if (grams.length === 0) return null
  const min = Math.min(...grams)
  const max = Math.max(...grams)
  return min === max
    ? t('storefront.product.weight_grams', { grams: min })
    : t('storefront.product.weight_range', { min, max })
}

export default function ProductPage({ product, selection: linked, seo, chat }: Props) {
  const { store, paths } = useStorefront()
  const { url } = usePage()
  const axes = product.option_axes
  const [selection, setSelection] = useState<Selection>(() =>
    selectionOf(axes, product.variants.find((variant) => variant.id === linked.variant_id) ?? null)
  )
  const states = axisStates(axes, product.variants, selection)
  const chosen = selectedVariant(axes, product.variants, selection)
  const primary = axes[0]
  const primaryLabel = primary
    ? (primary.values.find((value) => value.code === selection[primary.code])?.label ?? null)
    : null
  const labelOf = (axisCode: string, valueCode: string) =>
    axes.find((axis) => axis.code === axisCode)?.values.find((value) => value.code === valueCode)
      ?.label ?? valueCode
  // The axis a press of "Add to cart" found without a value: its prompt shows until it has one.
  const [promptAxis, setPromptAxis] = useState<string | null>(null)
  const promptFor = promptAxis !== null && selection[promptAxis] === undefined ? promptAxis : null
  const promptedAxis = axes.find((axis) => axis.code === promptFor)
  const linkedSoldOut = product.variants.find(
    (variant) => variant.id === linked.sold_out_variant_id
  )
  const firstImage = product.media[0]
  const chatEntry: ChatEntry = {
    entryPoint: 'product',
    shopSlug: product.shop.slug,
    shopName: product.shop.name,
    productPublicId: product.public_id,
    productTitle: product.title,
    // A product without an image store (the tests, a local server) has an empty `src`: no photo.
    photo: firstImage?.src ? { src: firstImage.src, alt: firstImage.alt } : null,
  }
  const chatInLinks = chatEntryVisible({
    enabled: chat.enabled,
    shopActive: true,
    place: 'product',
  })
  const chatInBar = chatEntryVisible({
    enabled: chat.enabled,
    shopActive: true,
    place: 'buy_bar',
  })
  const { buy, buttonRef, soldOutRef } = useAddToCart({
    axes,
    variants: product.variants,
    selection,
    onIncomplete: (axis) => {
      setPromptAxis(axis.code)
      // The first value that can be chosen, so a keyboard user lands in the group.
      document
        .querySelector<HTMLInputElement>(`input[name="axis-${axis.code}"]:not(:disabled)`)
        ?.focus()
    },
  })

  function onChoose(axisCode: string, valueCode: string) {
    const result = choose(axes, product.variants, selection, axisCode, valueCode)
    setSelection(result.selection)
    const variant = selectedVariant(axes, product.variants, result.selection)
    // The prop follows the URL, so the page restored from history (Back) shows this choice.
    router.replace({
      url: withVariant(url, variant?.id ?? null),
      props: (current) => ({
        ...current,
        selection: { variant_id: variant?.id ?? null, sold_out_variant_id: null },
      }),
      preserveScroll: true,
      preserveState: true,
    })
    const axis = axes.find((item) => item.code === axisCode)!
    const label = labelOf(axisCode, valueCode)
    if (result.cleared) {
      const cleared = axes.find((item) => item.code === result.cleared!.axis)!
      announce(
        t(
          result.cleared.reason === 'not_offered'
            ? 'storefront.product.cleared_not_available'
            : 'storefront.product.cleared_sold_out',
          {
            axis: cleared.name,
            value: labelOf(cleared.code, result.cleared.value),
            primary: label,
            axisLower: cleared.name.toLowerCase(),
          }
        )
      )
    } else if (variant) {
      announce(
        t('storefront.product.selected_full', {
          axis: axis.name,
          value: label,
          price: formatNPR(variant.price.amount_minor),
          stock:
            variant.available_capped <= LOW_STOCK
              ? t('storefront.product.only_left_lower', { count: variant.available_capped })
              : t('storefront.product.in_stock'),
        })
      )
    } else {
      announce(t('storefront.product.selected', { axis: axis.name, value: label }))
    }
  }

  const prices = product.variants.map((variant) => variant.price.amount_minor)
  const min = chosen ? chosen.price.amount_minor : Math.min(...prices)
  const max = chosen ? chosen.price.amount_minor : Math.max(...prices)
  const single = chosen ?? onePrice(product)
  const saving = single
    ? discountPercent(single.price.amount_minor, single.compare_at?.amount_minor ?? null)
    : null
  const currency = product.variants[0].price.currency
  const weight = weightText(product)
  const details: { label: string; value: string }[] = [
    {
      label: t('storefront.product.brand'),
      value: product.brand?.name ?? t('storefront.product.own_label'),
    },
    ...product.attributes.map((attribute) => ({
      label: attribute.name,
      value: attribute.values.map((value) => value.label).join(', '),
    })),
    ...(weight ? [{ label: t('storefront.product.weight'), value: weight }] : []),
    { label: t('storefront.product.producer'), value: product.disclosures.manufacturer_name },
    ...(product.disclosures.is_imported && product.disclosures.country_of_origin_name
      ? [
          {
            label: t('storefront.product.origin'),
            value: product.disclosures.country_of_origin_name,
          },
        ]
      : []),
    { label: t('storefront.product.warranty'), value: product.disclosures.warranty_text },
    { label: t('storefront.product.care'), value: product.disclosures.care_and_precautions },
  ]

  return (
    <>
      <Head title={product.title}>
        <script
          head-key="json-ld"
          type="application/ld+json"
          // JSON-LD is data, not script; the server escaped it (jsonLdScript), so no text can close the tag.
          // eslint-disable-next-line react/no-danger
          dangerouslySetInnerHTML={{ __html: seo.json_ld }}
        />
      </Head>
      <SocialMeta
        title={product.title}
        description={product.description}
        image={product.media[0]?.src || null}
        type="product"
        priceMinor={min}
      />
      <PageSeo canonical={seo.canonical} noindex={false} />
      <div className="mx-auto max-w-7xl py-4">
        <nav aria-label={t('storefront.listing.breadcrumb')} className="mb-4 text-sm">
          <ol className="text-muted-foreground flex flex-wrap items-center gap-1">
            <li>
              <Link href={paths.home} className="hover:underline">
                {store ? store.name : t('storefront.listing.home')}
              </Link>
            </li>
            {product.categories.map((category) => (
              <li key={category.slug} className="flex items-center gap-1">
                <ChevronRightIcon aria-hidden="true" className="size-3.5" />
                <Link href={paths.category(category.slug)} className="hover:underline">
                  {category.name}
                </Link>
              </li>
            ))}
            <li className="flex min-w-0 items-center gap-1">
              <ChevronRightIcon aria-hidden="true" className="size-3.5" />
              <span aria-current="page" className="text-foreground truncate">
                {product.title}
              </span>
            </li>
          </ol>
        </nav>
        <div className="grid grid-cols-1 gap-8 md:grid-cols-2 lg:grid-cols-12 lg:gap-x-12">
          <ProductGallery
            media={product.media}
            color={primary?.code === 'color' ? (selection.color ?? null) : null}
            className="lg:col-span-7"
          />
          <div className="flex min-w-0 flex-col gap-5 lg:col-span-5">
            <div>
              {product.brand ? (
                <p className="text-muted-foreground text-sm">{product.brand.name}</p>
              ) : null}
              <h1
                tabIndex={-1}
                className="font-display text-3xl leading-tight font-semibold tracking-tight break-words outline-none md:text-4xl"
              >
                {product.title}
              </h1>
              <p className="text-muted-foreground mt-1 text-sm">
                <Link
                  href={storefrontPaths(product.shop.slug).home}
                  className="underline underline-offset-4"
                >
                  {t('storefront.product.sold_by', { shop: product.shop.name })}
                </Link>
              </p>
              <ShopLinks
                className="mt-3"
                social={product.shop.social}
                shop={product.shop.name}
                message={t('common.shop_links.about_product', {
                  title: product.title,
                  url: seo.canonical,
                })}
                chat={chatInLinks ? <ChatLauncher entry={chatEntry} variant="button" /> : null}
              />
            </div>
            <div className="flex flex-col gap-1">
              <div className="flex flex-wrap items-baseline gap-x-3">
                <PriceTag
                  min={{ amount_minor: min, currency }}
                  max={{ amount_minor: max, currency }}
                  compareAt={single?.compare_at ?? null}
                  className="text-2xl"
                />
                {saving === null ? null : (
                  <span className="text-brand text-sm font-medium">
                    {t('storefront.product.discount', { percent: saving })}
                  </span>
                )}
              </div>
              <p className="text-muted-foreground text-xs">
                {t('storefront.product.tax_included')}
              </p>
            </div>
            {linkedSoldOut && axes.length > 0 ? (
              <p role="status" className="bg-muted rounded-md px-3 py-2 text-sm">
                {t('storefront.product.link_sold_out', {
                  values: axes
                    .map((axis) => labelOf(axis.code, linkedSoldOut.option_values[axis.code]))
                    .join(', '),
                })}
              </p>
            ) : null}
            {axes.length > 0 ? (
              <VariantPicker
                axes={axes}
                states={states}
                selection={selection}
                primaryLabel={primaryLabel}
                prompt={
                  promptedAxis
                    ? { axis: promptedAxis.code, text: selectPrompt(promptedAxis) }
                    : null
                }
                onChoose={onChoose}
              />
            ) : null}
            <StockBadge variant={chosen} />
            <ServiceSummary delivery={product.delivery} returnPolicy={product.shop.return_policy} />
            <AddToCart buy={buy} buttonRef={buttonRef} soldOutRef={soldOutRef} />
            {/* At the foot of the buy column (redesign 2): the photos have the other column to themselves. */}
            <div className="mt-2 border-t">
              <Disclosure heading={t('storefront.product.description_heading')} open>
                <p className="text-sm whitespace-pre-line">{product.description}</p>
              </Disclosure>
              <Disclosure heading={t('storefront.product.details_heading')}>
                <dl className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
                  {details.map((row) => (
                    <div key={row.label} className="contents">
                      <dt className="text-muted-foreground">{row.label}</dt>
                      <dd className="whitespace-pre-line">{row.value}</dd>
                    </div>
                  ))}
                </dl>
              </Disclosure>
            </div>
          </div>
        </div>
        <StickyBuyBar
          buy={buy}
          buttonRef={buttonRef}
          soldOutRef={soldOutRef}
          chat={chatInBar ? chatEntry : null}
          price={{
            min: { amount_minor: min, currency },
            max: { amount_minor: max, currency },
            compareAt: single?.compare_at ?? null,
          }}
        />
      </div>
    </>
  )
}
