import type { HttpContext } from '@adonisjs/core/http'
import { DomainError } from '#exceptions/domain_error'
import { navigationEntry, type NavigationEntry } from '#modules/catalog/navigation'
import { activeCategoryTree, listedCategoryPath, storeCategoryTree } from '#modules/catalog/queries'
import { publicStore } from '#modules/shops/queries'
import { renderListing } from '#controllers/support/listing_page'

/*
 * The storefront listing pages (docs/08 §2.2, §11.1; 01 AC-FR-SRCH-001-1 to
 * -4, AC-FR-SRCH-005-2; ADR-0017 decisions 6 and 8; R1-S part 3d-i):
 * `/men`, `/women` and the navigation entries below them (fixed routes, one
 * per entry of `navigation.ts`, no catch-all), `/c/{categorySlug}` and
 * `/search`. They read the listing as `listProducts` does, with the same
 * parser and allowlist (06 §2.1, §6.3).
 *
 * - The path carries the navigation entry or the category, so `nav` never
 *   appears in a page URL, `category` only on `/search`, and `audience` not
 *   on a navigation entry's page. Any parameter the page does not take, or
 *   takes but finds invalid, is dropped with a 301 to the remaining URL in
 *   canonical order (AC-FR-SRCH-001-3, AC-J01-03), `Cache-Control: private,
 *   max-age=86400` as every 301 (ADR-0017 decision 6).
 * - The canonical link names the unrefined listing's first page; a later
 *   page of an unrefined listing names itself with its `page`. `/search`,
 *   a page past the last and a refined view with no matches are `noindex`;
 *   the first page of an empty category stays indexable (ADR-0017 decision
 *   8).
 * - `/shops/{shopSlug}` (01 FR-SRCH-003, FR-SHOP-016; store part S3) is the page
 *   of one store, whether or not the marketplace lists it: its own details, its
 *   products, and only the categories and brands it has. It takes a search and a
 *   category, as `/search` does, and no `shop`. An unknown slug, a draft store and
 *   a shop that is not `active` are one 404 page; a retired slug, or another case
 *   of the current one, answers 301 to the current address with the query kept. A
 *   store outside the marketplace is `noindex`, because it is found by its link.
 * - A category that is not listed, like an unknown one, is the 404 page,
 *   and so is a navigation entry whose category is not listed or whose
 *   audience value is not offered: never an indexable empty page.
 */

export default class ListingController {
  async navigation(ctx: HttpContext) {
    const entry = navigationEntry(ctx.route!.pattern) as NavigationEntry
    const audienceEntry = navigationEntry(`/${entry.audience}`)!
    const categoryPath =
      entry.categorySlug === null ? null : await listedCategoryPath(entry.categorySlug)
    if (entry.categorySlug !== null && categoryPath === null) throw new DomainError('NOT_FOUND')
    return renderListing(ctx, {
      kind: 'navigation',
      path: entry.path,
      heading: entry.title,
      categorySlug: entry.categorySlug,
      categoryPath,
      audience: entry.audience,
      breadcrumbs:
        entry.categorySlug === null
          ? [{ label: entry.title, href: entry.path }]
          : [
              { label: audienceEntry.title, href: audienceEntry.path },
              { label: entry.label, href: entry.path },
            ],
    })
  }

  async category(ctx: HttpContext) {
    const slug = ctx.params.categorySlug as string
    const path = await listedCategoryPath(slug)
    if (path === null) throw new DomainError('NOT_FOUND')
    const tree = await activeCategoryTree()
    const trail: { label: string; href: string }[] = []
    let level = tree
    for (const segment of path.split('/').filter(Boolean)) {
      const node = level.find((item) => item.slug === segment)
      if (!node) break
      trail.push({ label: node.name, href: `/c/${node.slug}` })
      level = node.children
    }
    return renderListing(ctx, {
      kind: 'category',
      path: `/c/${slug}`,
      heading: trail.at(-1)?.label ?? slug,
      categorySlug: slug,
      categoryPath: path,
      audience: null,
      breadcrumbs: trail,
      tree,
    })
  }

  async search(ctx: HttpContext) {
    return renderListing(ctx, {
      kind: 'search',
      path: '/search',
      heading: '',
      categorySlug: null,
      categoryPath: null,
      audience: null,
      breadcrumbs: [],
    })
  }

  async store(ctx: HttpContext) {
    const asked = String(ctx.params.shopSlug)
    const store = await publicStore(asked)
    if (!store) throw new DomainError('NOT_FOUND')
    // The page is inside the store too: its header, its cart count and its links (store part S3b).
    ctx.store = store
    return renderListing(ctx, {
      kind: 'store',
      path: `/shops/${store.slug}`,
      heading: store.name,
      categorySlug: null,
      categoryPath: null,
      audience: null,
      breadcrumbs: [],
      tree: await storeCategoryTree(store.id),
      store,
      moved: asked !== store.slug,
    })
  }
}
