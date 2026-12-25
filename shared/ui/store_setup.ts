import type { Problem } from '../api/problem.js'

/*
 * The "Your store" section of the seller's settings (docs/08 §2.5; 01 FR-SHOP-016; store part S4b).
 */

/*
 * What customers find at the store's link now:
 * - `published`: the store, open to anyone with the link;
 * - `draft`: nothing yet;
 * - `closed`: nothing, because the shop itself is not `active`, whatever its storefront says. Its
 *   storefront cannot be changed until it is (the `storefront` gate, docs/07 §4.4).
 */
export type StoreState = 'published' | 'draft' | 'closed'

type Picture = { media_asset_id: string } | null

export type StoreSetup = {
  status: string
  version: number
  storefront: { published_at: string | null; marketplace_listed: boolean }
  logo: Picture
  banner: Picture
}

export function storeState(shop: Pick<StoreSetup, 'status' | 'storefront'>): StoreState {
  if (shop.status !== 'active') return 'closed'
  return shop.storefront.published_at === null ? 'draft' : 'published'
}

// What one press in the section asks for: one member of `updateStorefront` or `updateShopProfile`.
export type StoreChange =
  | { published: boolean }
  | { marketplace_listed: boolean }
  | { logo_media_id: string | null }
  | { banner_media_id: string | null }

function valueOf(shop: StoreSetup, change: StoreChange) {
  if ('published' in change) return shop.storefront.published_at !== null
  if ('marketplace_listed' in change) return shop.storefront.marketplace_listed
  if ('logo_media_id' in change) return shop.logo?.media_asset_id ?? null
  return shop.banner?.media_asset_id ?? null
}

// What a press would change, as the page shows it when the press is made.
export const seenBy = (shop: StoreSetup, change: StoreChange) => valueOf(shop, change)

/*
 * A 412 says that somebody saved the shop since this page read it. When what the press changes is
 * still as the page showed it, the press is sent once more on the version now saved: it overwrites
 * nothing the seller has not seen. Otherwise the section shows what is saved now, and says so.
 */
export const stillAsShown = (shown: StoreSetup, saved: StoreSetup, change: StoreChange) =>
  valueOf(shown, change) === valueOf(saved, change)

/*
 * Two parts of the settings page save the same row under one version (`shops.version`, docs/06 §8):
 * the store section, which holds nothing typed, and the form, which does. `newest` is what the
 * section shows. `afterStoreSave` is the form's copy once the section has saved: the saved shop,
 * when the save was made on the very version the form stands on, so nothing the form shows has
 * changed under it. Otherwise somebody else saved in between, and the form keeps its own: its next
 * save meets the 412 that lists what changed (docs/08 §7.1 "Concurrent edits"), where a silent
 * step to the new version would send back older values of fields the seller never touched.
 */
type Versioned = { version: number }

export const newest = <T extends Versioned>(known: T, other: T): T =>
  other.version > known.version ? other : known

export const afterStoreSave = <T extends Versioned>(form: T, from: number, saved: T): T =>
  form.version === from ? saved : form

/*
 * One press of the section, from the page to the saved shop (`StoreSection` sends it).
 *
 * The section saves one change at a time, and never while the form's save is on its way: they share
 * one version. A button waits by being disabled, but a picture is ready when it is ready, so its
 * save waits here for its turn instead of failing. `now` is read afresh each time, because a wait
 * may outlast the page the press was made on. `send` answers null when another request got in
 * first, which is one more wait. `seen` is what stood there when the press was made: once its turn
 * comes and something else stands there, somebody else put it there, and nothing is sent.
 *
 * A 412 is met as `stillAsShown` says, once: a second in a row means that somebody is saving this
 * shop right now, and the seller looks before trying again.
 */
export type SaveAnswer<T> =
  | { ok: true; shop: T }
  // `current`: the shop as saved now, in the answer to a 412; null for every other problem.
  | { ok: false; problem: Problem; current: T | null }
  | { ok: false; offline: true }

export type StoreNow<T> = {
  // The newest shop the page shows.
  shop: T
  // A save of the section or of the form is on its way.
  busy: boolean
  // RATE_LIMITED holds the calls, for up to an hour: nothing waits that long, and the notice shows.
  limited: boolean
  // The page is no longer there to save for.
  gone: boolean
}

export type StoreSave<T> =
  | { kind: 'saved'; from: number; shop: T }
  | { kind: 'moved' }
  | { kind: 'refused'; problem: Problem }
  | { kind: 'offline' }
  | { kind: 'limited' }
  | { kind: 'gone' }

export async function saveStore<T extends StoreSetup>({
  change,
  seen,
  now,
  send,
  onFound,
  pause,
}: {
  change: StoreChange
  seen: ReturnType<typeof seenBy>
  now: () => StoreNow<T>
  send: (change: StoreChange, version: number) => Promise<SaveAnswer<T> | null>
  // The shop a 412 answered, for the page to show.
  onFound: (current: T) => void
  pause: () => Promise<void>
}): Promise<StoreSave<T>> {
  let found: T | null = null
  for (;;) {
    const page = now()
    if (page.gone) return { kind: 'gone' }
    if (page.limited) return { kind: 'limited' }
    if (page.busy) {
      await pause()
      continue
    }
    const shown: T = found === null ? page.shop : newest(page.shop, found)
    if (seenBy(shown, change) !== seen) return { kind: 'moved' }
    const answer = await send(change, shown.version)
    if (answer === null) {
      await pause()
      continue
    }
    if (answer.ok) return { kind: 'saved', from: shown.version, shop: answer.shop }
    if ('offline' in answer) return { kind: 'offline' }
    if (answer.current === null) return { kind: 'refused', problem: answer.problem }
    onFound(answer.current)
    if (found !== null || !stillAsShown(shown, answer.current, change)) return { kind: 'moved' }
    found = answer.current
  }
}
