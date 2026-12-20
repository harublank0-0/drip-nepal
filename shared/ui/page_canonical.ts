/*
 * The preferred address of a page (docs/08 §2.2; ADR-0017 decision 8; T-CAT-006): the `seo.canonical`
 * that its server controller gives it, or null when the page has none. `SocialMeta` names this
 * address, and no other, in the tag a shared link is previewed from (`og:url`), because the page's
 * own address may carry a token (`/messages/open/{token}`, `/verify-email?token=`, docs/07 §3.8) or
 * a query that the preferred address leaves out. Props are read as unknown: only the pages that
 * have `seo` have it, so it is no member of the shared props.
 */
export function pageCanonical(props: unknown): string | null {
  if (typeof props !== 'object' || props === null || !('seo' in props)) return null
  const seo = props.seo
  if (typeof seo !== 'object' || seo === null || !('canonical' in seo)) return null
  const canonical = seo.canonical
  return typeof canonical === 'string' && canonical !== '' ? canonical : null
}
