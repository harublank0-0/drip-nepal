/*
 * The catalogs a surface's pages load before they render (docs/09 §13.10;
 * R1-S part 2f-i), by page name prefix: `seller.json` for the seller pages
 * and `admin.json` for the admin pages (R1-S part 3d-iii-b-2), and `auth.json`
 * for the sign-in, sign-up and password pages (R1-S part 4g-i), whose strings
 * are used nowhere else, so the other pages do not carry them (T-UI-012, the
 * 250 KB storefront budget). The auth pages are server-rendered, so
 * inertia/ssr.tsx loads their catalog before it renders them, as
 * inertia/app.tsx does in the browser. The links to the legal documents, which
 * the checkout page shows too, are in `common.json`. The storefront, payments
 * and errors pages need no catalog from here: theirs are in every bundle.
 */
export const LATER_CATALOGS = { seller: 'seller/', admin: 'admin/', auth: 'auth/' } as const

export type LaterCatalog = keyof typeof LATER_CATALOGS

export function catalogsFor(page: string): LaterCatalog[] {
  return (Object.keys(LATER_CATALOGS) as LaterCatalog[]).filter((file) =>
    page.startsWith(LATER_CATALOGS[file])
  )
}
