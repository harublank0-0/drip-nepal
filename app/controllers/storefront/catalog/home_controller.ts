import type { HttpContext } from '@adonisjs/core/http'
import { appUrl, mediaPublicUrl } from '#config/storefront'
import { mfaWithin } from '#middleware/platform_staff_middleware'
import { navigationEntry } from '#modules/catalog/navigation'
import { activeCategoryTree, homeListings, type ListingCardRow } from '#modules/catalog/queries'
import { MFA_WINDOW_MS, activeStaffRole, staffMay } from '#modules/identity/staff'
import { HOME_ARRIVALS } from '#shared/ui/home_grid'
import { listingPageCardJson } from '#transformers/catalog/storefront_transformer'

/*
 * `/`, the storefront home (docs/08 §2.2, §3.1; R1-S part 3d-iii-b-2;
 * redesign 2, home), which replaces in place the interim page of M1 part 3:
 * server-rendered in the storefront layout (ADR-0003), open to everyone, no
 * `guest` (T-UI-025). Every redirect after sign-in, after a verified link and
 * away from the guest pages still lands here.
 *
 * - `hero`: the two audience panels, each the audience page's path and the
 *   photo of the newest listing tagged for that audience (`src` and `srcset`
 *   as `<img>` takes them), or `null` without one: an audience the catalogue
 *   does not offer, no listing for it, or no public image store. A product
 *   tagged for both audiences is the men's panel only; the women's panel then
 *   takes the next newest, so the two photos differ.
 * - `new_arrivals`: the newest listed products, in the listing pages' newest
 *   order (`homeListings`, reads without a count), at most
 *   `HOME_ARRIVALS`, in stock or not, without the (at most two) products the
 *   hero shows; none when nothing is left, and the page leaves the row out.
 * - `categories`: the top-level categories the storefront lists.
 * - `admin_link`: true for an active staff member with TOTP enrolled whose
 *   role may open `/admin/logistics`, today's only admin page, and whose
 *   session holds MFA from the last 12 hours, as `platformStaff` requires,
 *   so the link never leads to the 403 page or the `/mfa` redirect (the UI
 *   hides, the server decides, docs/08 §11.6).
 * - `seo`: the canonical URL. Featured shops wait for other vendors.
 */

type HeroPanel = { href: string; image: { src: string; srcset: string } | null }

// A panel's photo is its listing's primary image; no URL (no public store) is no photo.
function heroPanel(audience: 'men' | 'women', row: ListingCardRow | null): HeroPanel {
  const href = navigationEntry(`/${audience}`)!.path
  if (row === null) return { href, image: null }
  const { src, srcset } = listingPageCardJson(row, mediaPublicUrl).image
  return { href, image: src === '' ? null : { src, srcset } }
}

export default class HomeController {
  async show(ctx: HttpContext) {
    const user = ctx.auth.user
    const role = user?.status === 'active' ? await activeStaffRole(user.id) : null
    const adminLink =
      role !== null && staffMay(role, 'platform.logistics.manage') && mfaWithin(ctx, MFA_WINDOW_MS)
    const { men, women, arrivals } = await homeListings(HOME_ARRIVALS)
    const tree = await activeCategoryTree()
    return ctx.inertia.render('storefront/home', {
      admin_link: adminLink,
      hero: { men: heroPanel('men', men), women: heroPanel('women', women) },
      new_arrivals: arrivals.map((row) => listingPageCardJson(row, mediaPublicUrl)),
      categories: tree.map((node) => ({ slug: node.slug, name: node.name })),
      seo: { canonical: `${appUrl}/` },
    })
  }
}
