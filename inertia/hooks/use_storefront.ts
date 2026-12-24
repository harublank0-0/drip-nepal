import { useMemo } from 'react'
import { usePage } from '@inertiajs/react'
import type { Data } from '@generated/data'
import { storefrontPaths } from '@shared/ui/storefront_paths'
import { storefrontClient } from '~/lib/storefront_client'

/*
 * Where the shopper is (docs/08 §2.2; 01 AC-FR-SHOP-016-7; store part S3b): `store`, the store of its
 * own whose page this is, or null in the marketplace (the shared prop
 * `current_store`); `paths`, the addresses of
 * the shopping pages from here; and `api`, the cart's and the checkout's calls for this cart.
 * Every link to a shopping page and every such call goes through it, so a shopper stays in the
 * store they came to.
 */
export function useStorefront() {
  const { current_store: store } = usePage<Data.SharedProps>().props
  const slug = store?.slug ?? null
  return useMemo(
    () => ({ store, paths: storefrontPaths(slug), api: storefrontClient(slug) }),
    [store, slug]
  )
}
