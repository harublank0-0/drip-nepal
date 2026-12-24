import type { OrderCommentAudience, OrderCommentKind } from '../orders/order_comment.js'

/*
 * What the order's page shows of the comments on an order (docs/08 §4.3 `OrderComments`; 06 §13.5
 * `listShopOrderComments`; T-UI-107), without a browser: the comments held, how the newest page
 * read again and the earlier ones join them, and what a filter leaves.
 */
export type OrderComment = {
  id: string
  audience: OrderCommentAudience
  kind: OrderCommentKind
  author: { type: 'shop' | 'courier'; role: string | null }
  // The courier whose staff can read it; null for a note for the team.
  courier_name: string | null
  // Null outside the rule of the recipient's contact (07 §5.2).
  body: string | null
  posting: 'pending' | 'posted' | 'unknown' | 'failed' | null
  written_at: string
}

// One answer of the list, newest first.
export type CommentPage = { items: readonly OrderComment[]; next_cursor: string | null }

// Oldest first. `earlier` is how the ones before are asked for: from a cursor, or, with none yet,
// from the newest; null once the first comment is held.
export type CommentFeed = {
  items: readonly OrderComment[]
  earlier: { cursor: string | null } | null
}

const earlierFrom = (cursor: string | null) => (cursor === null ? null : { cursor })

const inOrder = (a: OrderComment, b: OrderComment) =>
  a.written_at === b.written_at
    ? Number(a.id > b.id) - Number(a.id < b.id)
    : Number(a.written_at > b.written_at) - Number(a.written_at < b.written_at)

// Each comment once, as it was read last.
function joined(held: readonly OrderComment[], read: readonly OrderComment[]) {
  const byId = new Map(held.map((comment) => [comment.id, comment]))
  for (const comment of read) byId.set(comment.id, comment)
  return [...byId.values()].sort(inOrder)
}

export const feedOf = (page: CommentPage): CommentFeed => ({
  items: joined([], page.items),
  earlier: earlierFrom(page.next_cursor),
})

/*
 * The newest page, read again. Where it reaches back to what is held, what is new joins and how a
 * post went is brought up to date; one written here since the page was read stays. Where it does
 * not, after a long gap, it takes the place of all that is held (`feedOf`): the ones between could
 * not be asked for otherwise.
 */
export function reachesBack(feed: CommentFeed, page: CommentPage) {
  if (page.next_cursor === null) return true
  const held = new Set(feed.items.map((comment) => comment.id))
  return page.items.some((comment) => held.has(comment.id))
}

export const withNewest = (feed: CommentFeed, page: CommentPage): CommentFeed => ({
  items: joined(feed.items, page.items),
  earlier: page.next_cursor === null ? null : feed.earlier,
})

export const withEarlier = (feed: CommentFeed, page: CommentPage): CommentFeed => ({
  items: joined(feed.items, page.items),
  earlier: earlierFrom(page.next_cursor),
})

// One just written here, before the page is read again.
export const withWritten = (feed: CommentFeed, comment: OrderComment): CommentFeed => ({
  items: joined(feed.items, [comment]),
  earlier: feed.earlier,
})

/*
 * What a filter leaves of the feed, at once. `held` is what was asked for under that filter, whose
 * earlier comments are asked for by themselves; before the first such request that is from the
 * newest on, since a cursor belongs to its filter.
 */
export function ofAudience(
  all: CommentFeed,
  held: CommentFeed | undefined,
  audience: OrderCommentAudience
): CommentFeed {
  const items = joined(
    held?.items ?? [],
    all.items.filter((comment) => comment.audience === audience)
  )
  if (all.earlier === null) return { items, earlier: null }
  return { items, earlier: held ? held.earlier : { cursor: null } }
}

/*
 * Who the next comment is for. "The courier too" is chosen for the parcel a courier has now, so it
 * ends when that changes: when no courier has it any more, when another one does, and when one has
 * it again. Nothing then goes to a courier that was not chosen for it (01 AC-FR-SHOP-017-13).
 */
export type AudienceChoice = {
  audience: OrderCommentAudience
  // The courier that had the parcel when it was chosen.
  sharedWith: string | null
}

export const onlyTeam = (sharedWith: string | null): AudienceChoice => ({
  audience: 'team',
  sharedWith,
})

export const choiceNow = (choice: AudienceChoice, sharedWith: string | null): AudienceChoice =>
  sharedWith !== null && choice.sharedWith === sharedWith ? choice : onlyTeam(sharedWith)

// Once the words are held back, also those an answer asked for before still brings.
export const withoutWords = (feed: CommentFeed): CommentFeed => ({
  ...feed,
  items: feed.items.map((comment) => ({ ...comment, body: null })),
})

export const COMMENT_FILTERS = ['all', 'team', 'courier'] as const
export type CommentFilter = (typeof COMMENT_FILTERS)[number]

// How many the page opens with, and reads again by itself.
export const NEWEST_COMMENTS = 10

// A post on its way is looked at again soon, while the page still reads it; else once a minute.
export const readsCommentsEvery = (feed: CommentFeed) =>
  feed.items.slice(-NEWEST_COMMENTS).some((comment) => comment.posting === 'pending')
    ? 10_000
    : 60_000
