import type { HttpContext } from '@adonisjs/core/http'
import { appUrl, mediaPublicUrl } from '#config/storefront'
import { DomainError } from '#exceptions/domain_error'
import { cappedTotal, parseListingQuery } from '#modules/catalog/domain/listing_query'
import {
  activeCategoryTree,
  type CategoryTreeNode,
  type ListingAudience,
  filterableAttributes,
  listedBrands,
  listedCategoryPath,
  listingFilterAttributes,
  listingPage,
} from '#modules/catalog/queries'
import type { PublicStore } from '#modules/shops/queries'
import {
  brandOptionJson,
  filterAttributeJson,
  filterCategoryJson,
  listingPageCardJson,
} from '#transformers/catalog/storefront_transformer'
import { storePageJson } from '#transformers/shops/public_shop_transformer'
import { storefrontPaths } from '#shared/ui/storefront_paths'
import {
  EMPTY_LISTING_STATE,
  isUnrefined,
  listingUrl,
  type ListingUrlState,
} from '#shared/ui/listing_url'

/*
 * One page of products with its filters, for the storefront's listing pages, a store's own page
 * (`ListingController`) and the seller's preview of it (`StorePreviewController`): the query parsed
 * and put in canonical form, the listing read, and what the filters offer. Which parameters a page
 * takes, and what is `noindex`, is described with the pages.
 *
 * `preview` is the store as it will be, for the members of the shop: its products whether or not the
 * store is published, on an address of the seller area. Its redirect is never kept by the browser.
 */
export type ListingBase = {
  path: string
  heading: string
  categorySlug: string | null
  // The listed category's path, read once by the caller.
  categoryPath: string | null
  audience: string | null
  breadcrumbs: { label: string; href: string }[]
  tree?: CategoryTreeNode[]
  // The slug asked for is not the store's current one.
  moved?: boolean
} & (
  | { kind: 'navigation' | 'category' | 'search'; store?: undefined }
  // The store whose page this is; `preview` for its own members, published or not.
  | { kind: 'store'; store: PublicStore; preview?: boolean }
)

// The pages that take a category in the query and offer the tree to choose it from.
const takesCategory = (base: ListingBase) => base.kind === 'search' || base.kind === 'store'

// The parameters a page takes beyond the listing's own: none, and fewer on some pages.
function refusedOn(base: ListingBase): string[] {
  const refused = ['nav']
  if (!takesCategory(base)) refused.push('category')
  if (base.kind === 'store') refused.push('shop')
  if (base.kind === 'navigation') refused.push('audience')
  return refused
}

function asList(value: unknown): string[] {
  if (value === undefined) return []
  return (Array.isArray(value) ? value : [value]).filter(
    (item): item is string => typeof item === 'string'
  )
}

// The query in URL form, from parameters the parser accepted.
function stateOf(query: Record<string, unknown>, codes: readonly string[]): ListingUrlState {
  const one = (name: string) => (typeof query[name] === 'string' ? (query[name] as string) : null)
  const number = (name: string) => (one(name) === null ? null : Number(one(name)))
  const q = one('q')?.trim() ?? null
  return {
    q,
    category: one('category'),
    values: Object.fromEntries(codes.map((code) => [code, asList(query[code])])),
    brand: asList(query.brand),
    shop: one('shop'),
    priceMinMinor: number('price_min_minor'),
    priceMaxMinor: number('price_max_minor'),
    inStock: one('in_stock') === 'true',
    sort: one('sort'),
    page: number('page') ?? 1,
    perPage: number('per_page') ?? EMPTY_LISTING_STATE.perPage,
  }
}

const absolute = (path: string) => `${appUrl}${path}`

// The top-level categories, which an empty listing suggests (AC-FR-SRCH-002-4).
function topCategoriesOf(tree: CategoryTreeNode[]) {
  return tree.map((node) => ({ slug: node.slug, name: node.name }))
}

export async function renderListing(ctx: HttpContext, base: ListingBase) {
  const preview = base.kind === 'store' && base.preview === true
  const filterable = await listingFilterAttributes()
  const codes = [...filterable.keys()]
  const query: Record<string, unknown> = { ...ctx.request.qs() }
  const dropped = refusedOn(base).filter((name) => name in query)
  for (const name of dropped) delete query[name]
  const parsed = parseListingQuery(query, filterable)
  if (base.moved || dropped.length > 0 || parsed.problems.length > 0) {
    // Drop what the page refused or found invalid, then whatever that leaves invalid.
    for (const problem of parsed.problems) delete query[problem.parameter]
    const again = parseListingQuery(query, filterable)
    for (const problem of again.problems) delete query[problem.parameter]
    ctx.response.header('Cache-Control', preview ? 'private, no-store' : 'private, max-age=86400')
    return ctx.response
      .redirect()
      .status(preview ? 302 : 301)
      .toPath(listingUrl(base.path, stateOf(query, codes)))
  }
  const filters = parsed.filters!
  if (base.categorySlug !== null) filters.categorySlug = base.categorySlug
  // A preview names its shop in the audience: a draft's slug finds nothing.
  if (base.store && !preview) filters.shopSlug = base.store.slug
  let audienceValueId: string | null = null
  if (base.audience !== null) {
    const audienceId = filterable.get('audience')?.values.get(base.audience)
    // An audience no longer offered would list every audience: the page is gone instead.
    if (audienceId === undefined) throw new DomainError('NOT_FOUND')
    audienceValueId = audienceId
    filters.valueFilters.push({ column: 'audience_value_ids', ids: [audienceId] })
  }

  let audience: ListingAudience = 'marketplace'
  if (base.store) audience = preview ? { previewOf: base.store.id } : 'storefront'
  const { rows, counted } = await listingPage(filters, { audience })
  const { total, totalIsCapped } = cappedTotal(counted)
  // `q` as searched: the parser drops hyphens that would exclude.
  const state = { ...stateOf(query, codes), q: filters.q }
  // A search and a category are part of the search page, and refine a store's.
  const unrefined =
    isUnrefined(state) && !(base.store && (state.q !== null || state.category !== null))
  const pages = Math.min(Math.max(Math.ceil(total / filters.perPage), 1), 100)
  const canonicalState: ListingUrlState = {
    ...EMPTY_LISTING_STATE,
    q: base.store ? null : state.q,
    category: base.store ? null : state.category,
    page: unrefined ? state.page : 1,
  }
  const noindex =
    base.kind === 'search' ||
    (base.store !== undefined && (!base.store.marketplaceListed || state.q !== null)) ||
    (rows.length === 0 && filters.page > 1) ||
    (!unrefined && counted === 0)
  const categoryPath =
    base.categorySlug !== null
      ? base.categoryPath
      : filters.categorySlug === null
        ? null
        : await listedCategoryPath(filters.categorySlug)
  const attributes = await filterableAttributes(categoryPath)
  /*
   * A value the URL selects for an attribute this category does not use
   * (a category chosen on `/search` after it) keeps its group, so its chip
   * has a label and its box can be unticked.
   */
  const kept = Object.keys(state.values).filter(
    (code) =>
      state.values[code].length > 0 && !attributes.some((attribute) => attribute.code === code)
  )
  if (kept.length > 0) {
    const all = await filterableAttributes(null)
    attributes.push(...all.filter((attribute) => kept.includes(attribute.code)))
  }
  const facets = attributes.filter(
    (attribute) => !(base.kind === 'navigation' && attribute.code === 'audience')
  )
  // `/search` takes a category, so it offers the category tree (part 3d-i-b).
  const tree =
    base.tree ?? (counted === 0 || base.kind === 'search' ? await activeCategoryTree() : undefined)
  // A store's page suggests nothing of the marketplace.
  const suggestions = counted === 0 && tree && !base.store ? topCategoriesOf(tree) : []
  const brands = await listedBrands({
    categoryPath,
    audienceValueId,
    selected: state.brand,
    shopId: base.store?.id ?? null,
    audience,
  })

  const page = {
    listing: {
      cards: rows.slice(0, filters.perPage).map((row) => listingPageCardJson(row, mediaPublicUrl)),
      meta: {
        page: filters.page,
        per_page: filters.perPage,
        pages,
        total,
        total_is_capped: totalIsCapped,
        has_more: rows.length > filters.perPage,
      },
    },
    query: {
      q: state.q,
      category: state.category,
      values: Object.fromEntries(
        Object.entries(state.values).map(([code, values]) => [code, [...values]])
      ),
      brand: [...state.brand],
      shop: state.shop,
      price_min_minor: state.priceMinMinor,
      price_max_minor: state.priceMaxMinor,
      in_stock: state.inStock,
      sort: state.sort ?? filters.sort,
      page: filters.page,
      per_page: filters.perPage,
    },
    facets: facets.map(filterAttributeJson),
    brands: brands.map(brandOptionJson),
    categories: takesCategory(base) && tree ? tree.map(filterCategoryJson) : [],
    suggestions,
    seo: { canonical: absolute(listingUrl(base.path, canonicalState)), noindex },
  }
  const { path, heading } = base
  if (base.store) {
    const store = storePageJson(base.store, mediaPublicUrl)
    const props = { ...page, base: { path, heading }, store }
    return preview
      ? ctx.inertia.render('seller/store_preview', {
          ...props,
          store_url: absolute(storefrontPaths(base.store.slug).home),
          published: base.store.published,
        })
      : ctx.inertia.render('storefront/shop', props)
  }
  return ctx.inertia.render('storefront/listing', {
    ...page,
    base: { kind: base.kind, path, heading, breadcrumbs: base.breadcrumbs },
  })
}
