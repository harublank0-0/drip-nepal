import { isIPv4, isIPv6 } from 'node:net'
import limiter from '@adonisjs/limiter/services/main'
import { hmacKeys } from '#config/crypto'
import { keyedHash } from '#modules/platform/crypto/keyed_hash'

/*
 * Rate-limit keys and values (docs/06 §9.1, docs/04a §15.4). Callers never
 * build a limiter key themselves: `rateLimitKey` hashes the identifying part
 * with `HMAC_KEY_LIMITER`, so `rate_limits` holds no email, IP or user ID,
 * and every key has a fixed length whatever the input (T-SEC-101).
 */

type RateLimit = {
  // The key prefix of the 06 §9.1 "Key" column, before the hash.
  prefix: string
  requests: number
  duration: string
  // Past the limit, the key stays refused this long (the `mfa_user` lock, OD-50).
  blockDuration?: string
}

/*
 * The order lookup's limits (`lookupOrder`, 01 §4.7, 07 §4.6; R1-S part 5a), all
 * [Assumption] values that 06 §9.1 records and tunes from metrics:
 * - per client network, whatever the number: the guesses one network makes;
 * - per order number from one client network: the phone numbers one network may
 *   try against a number it knows;
 * - per order number from any network, a backstop four times the one above: the
 *   phone numbers everyone together may try against one number (a phone takes
 *   centuries to guess at that rate), while locking the real buyer out of the
 *   lookup takes at least four networks in the same hour (product owner,
 *   2026-12-01).
 * The lookup charges each before it reads anything and refunds none, so a hit
 * costs a point as a miss does.
 */
export const ORDER_LOOKUP_PER_NETWORK_HOUR = 30
export const ORDER_LOOKUP_PER_NUMBER_NETWORK_HOUR = 5
export const ORDER_LOOKUP_PER_NUMBER_HOUR = 20

/*
 * The limiters built so far, with the 06 §9.1 values [Assumption]. The
 * other rows of that table join with their operations (M1 and later).
 */
export const RATE_LIMITS = {
  // logIn, per account and client network; charged before the check, kept on failure only.
  login_acct_ip: { prefix: 'login:acct_ip', requests: 5, duration: '1 minute' },
  // logIn, per client network; checked before any credential work.
  login_ip: { prefix: 'login:ip', requests: 20, duration: '1 minute' },
  // Password re-entry (docs/07 §3.6): both keys checked before hashing, charged before the check.
  reauth_user: { prefix: 'reauth:user', requests: 5, duration: '15 minutes' },
  reauth_user_day: { prefix: 'reauth:user_day', requests: 10, duration: '24 hours' },
  // TOTP checks (docs/07 §3.9): per account, whatever the session or IP, more than 5 wrong
  // codes in 5 minutes block the account's checks for 15 minutes (OD-50, decided 2026-11-22).
  mfa_user: {
    prefix: 'mfa:user',
    requests: 5,
    duration: '5 minutes',
    blockDuration: '15 minutes',
  },
  // The per-source second layer behind `mfa_user` (proposed); it can refuse only after a
  // right code elsewhere cleared the account's key, since `mfa_user` crosses first otherwise.
  mfa: { prefix: 'mfa:user_ip', requests: 5, duration: '1 minute' },
  // startTotpEnrollment, per user, on each right password (proposed): `reauth` gives a right
  // password's points back, so this bounds the hashes and audit rows of repeated starts.
  totp_start: { prefix: 'totp_start:user', requests: 5, duration: '1 hour' },
  // signUp, per client network; charged on every valid request, known email or not (RF-38).
  // Mobile carriers put many phones behind one address (product owner, 2026-12-25).
  signup_ip: { prefix: 'signup:ip', requests: 30, duration: '1 hour' },
  // resendEmailVerification, per user (AC-FR-IAM-002-3).
  verify_resend: { prefix: 'verify:user', requests: 3, duration: '1 hour' },
  // requestPasswordReset, per email and per client network; charged on every valid
  // request, known email or not, so a 429 says nothing about an account (AC-FR-IAM-004-3).
  pwreset_email: { prefix: 'pwreset:email', requests: 3, duration: '1 hour' },
  pwreset_ip: { prefix: 'pwreset:ip', requests: 10, duration: '1 hour' },
  // resetPassword, per live token (proposed): charged before the new password is hashed.
  pwreset_token: { prefix: 'pwreset:token', requests: 5, duration: '1 hour' },
  // changePassword, per user, on each right current password (proposed): bounds the emails.
  password_change: { prefix: 'pwchange:user', requests: 5, duration: '1 hour' },
  // revokeAllSessions, per user, on every call (proposed): bounds the emails.
  revoke_all: { prefix: 'revoke_all:user', requests: 5, duration: '1 hour' },
  // updateMe, per user, on every call (proposed): a consent change writes an insert-only audit
  // row kept 7 years, so this bounds the rows one account can add.
  profile_update: { prefix: 'profile:user', requests: 20, duration: '1 hour' },
  // updateShopProfile, per user, on every call before any check (proposed, R1-S part 1b): each
  // change writes a `shop.profile_update` audit row, insert-only and kept 7 years.
  shop_profile_update: { prefix: 'shop_profile:user', requests: 20, duration: '1 hour' },
  // createMediaUpload, per shop whoever uploads, on every valid request (06 §9.1; R1-S part 2d).
  media_upload: { prefix: 'media:shop', requests: 120, duration: '1 hour' },
  // addCartItem, per user, or per guest token that has an active cart, on every call before any
  // check (06 §9.1, AC-FR-CART-001-4; R1-S part 4a): the key is the hex of the token's hash.
  cart_add: { prefix: 'cart:actor', requests: 60, duration: '1 minute' },
  // A guest's getCart, updateCartItem, removeCartItem and quoteCheckout whose cookie token has an
  // active cart, per token (the hex of its hash), first thing in the controller (06 §9.1; R1-S
  // parts 4a and 4e).
  cart_guest: { prefix: 'cart:guest', requests: 300, duration: '1 minute' },
  // Every guest cart call without an active cart for its token (no cookie, a made-up or an old
  // token), per client network, so a new token is never a new bucket (06 §9.1; R1-S part 4a).
  cart_guest_ip: { prefix: 'cart:guest_ip', requests: 60, duration: '1 minute' },
  // placeOrder, per user, on every call before any check (06 §9.1, AC-J05-16; R1-S part 4f): an
  // idempotent replay takes a point too. A guest has no user, so `place_order_guest` is theirs.
  place_order: { prefix: 'checkout:user', requests: 10, duration: '1 minute' },
  // A guest's placeOrder, per client network, on every call after the kill switch and the cart
  // admission (06 §9.1; R1-S part 4f-ii): a replay takes a point too.
  place_order_guest: { prefix: 'checkout:guest_ip', requests: 10, duration: '1 minute' },
  // The guest orders one client network places, counted when placed (06 §9.1, A-60; R1-S part
  // 4f-ii). `requests` is the default of the setting `guest_orders_per_network_hour`, which the
  // caller passes to `rateLimiter` as it reads it.
  guest_orders: { prefix: 'checkout:guest_orders_ip', requests: 30, duration: '1 hour' },
  // lookupOrder, per client network, on every call before the body is checked or anything is read
  // (06 §9.1; R1-S part 5a): bounds the guesses one network can make across all numbers.
  order_lookup: {
    prefix: 'order_lookup:ip',
    requests: ORDER_LOOKUP_PER_NETWORK_HOUR,
    duration: '1 hour',
  },
  // lookupOrder, per normalised order number and client network, on every call with a
  // well-formed body and before anything is read (06 §9.1; R1-S part 5a): bounds the phone
  // numbers one network can try against one number. Charged before `order_lookup_number`, so
  // a network past it takes no backstop point.
  order_lookup_number_ip: {
    prefix: 'order_lookup:number_ip',
    requests: ORDER_LOOKUP_PER_NUMBER_NETWORK_HOUR,
    duration: '1 hour',
  },
  // lookupOrder, per normalised order number, whoever asks, after `order_lookup_number_ip`
  // and before anything is read (06 §9.1; R1-S part 5a): the backstop on the phone numbers
  // everyone together can try against one number, whatever networks they come from.
  order_lookup_number: {
    prefix: 'order_lookup:number',
    requests: ORDER_LOOKUP_PER_NUMBER_HOUR,
    duration: '1 hour',
  },
  // cancelTrackedShopOrder (06 §9.1): per client network on every call, then per order number
  // and network, then per order number from anywhere for a browser that has the order, before
  // anything is read, so nobody can try phone numbers against an order.
  order_cancel_ip: {
    prefix: 'order_cancel:ip',
    requests: ORDER_LOOKUP_PER_NETWORK_HOUR,
    duration: '1 hour',
  },
  order_cancel_number_ip: {
    prefix: 'order_cancel:number_ip',
    requests: ORDER_LOOKUP_PER_NUMBER_NETWORK_HOUR,
    duration: '1 hour',
  },
  order_cancel_number: {
    prefix: 'order_cancel:number',
    requests: ORDER_LOOKUP_PER_NUMBER_HOUR,
    duration: '1 hour',
  },
  // Every other authenticated /api/v1 call, per user; admin calls use `api_staff` (06 §9.1).
  api_user: { prefix: 'api:user', requests: 300, duration: '1 minute' },
  api_staff: { prefix: 'admin:user', requests: 600, duration: '1 minute' },
  // The public reads, per client network (06 §9.1): since M1 part 6b the location cascades;
  // the catalog and shop reads join with M4. Charged signed in or not.
  catalog_ip: { prefix: 'public:ip', requests: 120, duration: '1 minute' },
  // lookUpAddress, per client network, on every call (06 §9.1) [Assumption].
  place_lookup_ip: { prefix: 'place_lookup:ip', requests: 5, duration: '1 minute' },
  // What lookUpAddress asks of OpenStreetMap, for the whole site: its policy's one a second.
  place_lookup_out: { prefix: 'place_lookup:out', requests: 1, duration: '1 second' },
  // searchPlaces, per client network, on every call: the form searches as words are typed.
  place_search_ip: { prefix: 'place_search:ip', requests: 30, duration: '1 minute' },
  // What searchPlaces asks of Photon, for the whole site [Assumption].
  place_search_out: { prefix: 'place_search:out', requests: 2, duration: '1 second' },
  // The three live-update routes (`live.events`, `live.subscribe`, `live.unsubscribe`), per client
  // network, on every call (06 §9.1 `live_ip` (proposed), 07 TM-24): a page opens one stream and
  // a few subscriptions, and a reconnect after a drop opens them again.
  live_ip: { prefix: 'live:ip', requests: 60, duration: '1 minute' },
  // A guest's call of the customer's chat operations whose `dn_chat` cookie names a browser,
  // per browser (the hex of its token hash), first thing in the controller (06 §9.1 `chat_guest`
  // (proposed), chat part C3): `api_user` charges no guest. The cart's figure.
  chat_guest: { prefix: 'chat:guest', requests: 300, duration: '1 minute' },
  // The same calls with no known browser (no cookie, a malformed one, or a token no row holds),
  // per client network, so a token the client chooses is never a new bucket (06 §9.1 `chat_guest_ip`
  // (proposed)). The cart's figure.
  chat_guest_ip: { prefix: 'chat:guest_ip', requests: 60, duration: '1 minute' },
  // The conversations one guest browser creates with `startConversation`, per browser (the hex of
  // its token hash, which exists before its row does), taken before the start's transaction for a
  // guest with no conversation to reuse and given back when none is created (06 §9.1
  // `chat_start_guest` (proposed), chat part C3, ruling R12) [Assumption A-70].
  chat_start_guest: { prefix: 'chat:start_guest', requests: 3, duration: '1 hour' },
  // The same, per client network. `requests` is the default of the setting
  // `guest_chats_per_network_hour`, which the caller passes to `rateLimiter` as it reads it (06 §9.1
  // `chat_start_guest_ip` (proposed)) [Assumption A-70].
  chat_start_guest_ip: { prefix: 'chat:start_guest_ip', requests: 5, duration: '1 hour' },
  // requestChatCode, per client network, on every valid request before anything is looked up, and
  // never given back (06 §9.1 `chat_code_ip` (proposed), chat part C3) [Assumption A-72]. It comes
  // before the two limits of the address, so one network cannot ask for codes for many addresses.
  // `requests` is the default of the setting `chat_codes_per_network_hour` (chat part C6), which
  // the caller passes to `rateLimiter` as it reads it: the figure of `pwreset_ip`.
  chat_code_ip: { prefix: 'chat:code_ip', requests: 10, duration: '1 hour' },
  // The same request, per email address, whichever browser asks, taken after `chat_code_ip`
  // whether or not chats exist for the address, so a 429 says nothing about them (06 §9.1
  // `chat_code_email` (proposed)) [Assumption A-72]: the figure of `pwreset_email`.
  chat_code_email: { prefix: 'chat:code_email', requests: 3, duration: '1 hour' },
  // The same, per address and 24 hours, taken last (06 §9.1 `chat_code_email_day` (proposed))
  // [Assumption A-72]: with five tries a code it leaves at most 50 guesses a day at one address.
  chat_code_email_day: { prefix: 'chat:code_email_day', requests: 10, duration: '24 hours' },
  // The limits on messages (06 §9.1, §13.8 "Limits on messages"; chat part C6, proposed)
  // [Assumption A-77]. They count attempts and nothing is given back: the chat controllers take them
  // once the body is valid and before anything the request names is looked up, the minute first, so
  // a message that the minute refuses takes no point of the day. A customer's two, taken by
  // `sendMessage` and `startConversation`: the key is the account's user ID, or for a guest the hex
  // of its cookie token's hash, which exists before the browser's row does. The two never share a
  // bucket: a user ID is a hyphenated UUID and the hex of a SHA-256 is 64 characters with no hyphen.
  chat_message: { prefix: 'chat:message', requests: 20, duration: '1 minute' },
  chat_message_day: { prefix: 'chat:message_day', requests: 300, duration: '24 hours' },
  // A guest's messages in one conversation, on top of the two above, per conversation ID and
  // shared by every guest browser that writes in it, since a new cookie is a new count above (06
  // §9.1 `chat_message_chat` (proposed)) [Assumption A-77]. Taken in the action, by `sendMessage`
  // and by a `startConversation` that reuses the conversation, never for an account.
  chat_message_chat: { prefix: 'chat:message_chat', requests: 300, duration: '24 hours' },
  // The same for `sendShopMessage`, per member over all the chats and shops the member answers,
  // and counted apart from what the same person writes as a customer.
  chat_message_shop: { prefix: 'chat:message_shop', requests: 20, duration: '1 minute' },
  chat_message_shop_day: { prefix: 'chat:message_shop_day', requests: 2000, duration: '24 hours' },
  // The conversations one account creates with `startConversation`, taken and given back as a
  // guest's `chat_start_guest` is (06 §9.1 `chat_start_user` (proposed), chat part C6)
  // [Assumption A-77].
  chat_start_user: { prefix: 'chat:start_user', requests: 10, duration: '1 hour' },
  // The uploads that one side of one conversation starts with `createChatPhoto` or
  // `createShopChatPhoto`, whoever of that side uploads (06 §9.1 `chat_photo` (proposed), chat
  // part C5) [Assumption A-74]. Key: the conversation's ID and the side. Taken in the action after
  // the conversation is found in the caller's scope, before the URL is signed, and never given back.
  chat_photo: { prefix: 'chat:photo', requests: 30, duration: '1 hour' },
  // A guest browser's `createChatPhoto` over all its chats, per browser (the hex of its token
  // hash), taken right after `chat_photo` (06 §9.1 `chat_photo_guest` (proposed)) [Assumption A-74].
  chat_photo_guest: { prefix: 'chat:photo_guest', requests: 30, duration: '1 hour' },
  // A photo's view (`viewChatPhoto`, `viewShopChatPhoto`), per reader, on every request, a 304 and a
  // refused one included (06 §9.1 `chat_photo_view` (proposed), chat part C5) [Assumption A-74].
  // Key: the signed-in user's ID, taken by the API limits middleware (`USER_LIMIT_OPERATIONS`), or
  // for a guest the hex of its browser's token hash, taken in the controller first thing; a browser
  // that is not known takes `chat_guest_ip` instead. It stands in for `api_user` and `chat_guest`,
  // whose 300 one page of 30 messages could use up with its 150 photos.
  chat_photo_view: { prefix: 'chat:photo_view', requests: 600, duration: '1 minute' },
  // Courier callbacks (docs/06 §9.1, M6): per client network before the token, then per account.
  webhook_ip: { prefix: 'webhook:ip', requests: 600, duration: '1 minute' },
  courier_callback: { prefix: 'courier_callback', requests: 120, duration: '1 minute' },
} as const satisfies Record<string, RateLimit>

export type RateLimitName = keyof typeof RATE_LIMITS

// Expands a valid IPv6 address (no zone) to its eight 16-bit groups.
function ipv6Groups(address: string): number[] {
  const parse = (part: string) =>
    part === ''
      ? []
      : part.split(':').flatMap((group) => {
          if (!group.includes('.')) return [Number.parseInt(group, 16)]
          const [a, b, c, d] = group.split('.').map(Number)
          return [(a << 8) | b, (c << 8) | d]
        })
  const gap = address.indexOf('::')
  if (gap === -1) return parse(address)
  const head = parse(address.slice(0, gap))
  const tail = parse(address.slice(gap + 2))
  return [...head, ...Array.from({ length: 8 - head.length - tail.length }, () => 0), ...tail]
}

/*
 * The client network of docs/07 §3.6, the `ip` of every IP-keyed limiter:
 * an IPv4 address as is, an IPv4-mapped IPv6 address (`::ffff:a.b.c.d`) as
 * that IPv4 address, and any other IPv6 address as its /64 prefix, so one
 * host cannot rotate through the addresses of its /64 into fresh buckets.
 * The input is `request.ip()`, which honours only trusted proxies
 * (config/app.ts). Anything else is returned as given.
 */
export function clientNetwork(ip: string): string {
  const address = ip.trim().toLowerCase().replace(/%.*$/, '')
  if (isIPv4(address) || !isIPv6(address)) return address
  const groups = ipv6Groups(address)
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
    return [groups[6] >> 8, groups[6] & 0xff, groups[7] >> 8, groups[7] & 0xff].join('.')
  }
  return `${groups
    .slice(0, 4)
    .map((group) => group.toString(16))
    .join(':')}::/64`
}

/*
 * `<prefix>:<hex HMAC-SHA256>`, the `hmac(a | b)` of 06 §9.1. The parts are
 * hashed as a JSON array, so no choice of parts can produce another's
 * input (`a|b`, `c` and `a`, `b|c` differ). An IP part must already be a
 * `clientNetwork()`.
 */
export function rateLimitKey(name: RateLimitName, ...parts: string[]) {
  const hash = keyedHash(hmacKeys.limiter.release(), JSON.stringify(parts)).toString('hex')
  return `${RATE_LIMITS[name].prefix}:${hash}`
}

/*
 * The limiter of a 06 §9.1 row on the configured store (config/limiter.ts). `requests` replaces
 * the row's value for a limit that a setting sets (`guest_orders`).
 */
export function rateLimiter(name: RateLimitName, options: { requests?: number } = {}) {
  const limit: RateLimit = RATE_LIMITS[name]
  const { duration, blockDuration } = limit
  const requests = options.requests ?? limit.requests
  return limiter.use(blockDuration ? { requests, duration, blockDuration } : { requests, duration })
}

/*
 * The operations of docs/06 §9.1 that another row bounds on every call or on
 * every success, built or not, so `api_user` and `api_staff` never charge
 * them a second time (the table's "every other authenticated call"), and
 * `logOut`, which always goes through: refusing it would keep a session
 * alive that its holder is ending (M1 part 6a). A row that counts only
 * failures (`login_acct_ip`, `reauth`, `mfa_user`, `mfa`) gives a success its
 * point back, so an operation whose own rows are only such rows is not in
 * this set and takes `api_user` as well: `replacePayoutAccount`,
 * `requestAccountDeletion`, the three shop courier-account operations,
 * `verifyMfaChallenge` and `confirmTotpEnrollment` (06 note 88, built
 * 2026-12-07). `changePassword` and `startTotpEnrollment` stay in:
 * `password_change` and `totp_start` bound every call that passes the
 * re-entry. The message writes of chat are not in it: the limits on messages
 * (`chat_message` and the rows beside it) come on top of `api_user` (06 §9.1),
 * as `chat_start_user` does. The API limits middleware reads it by route name, which is the
 * operationId (docs/09 §4.3). The per-network public reads are in
 * `IP_LIMIT_OPERATIONS` below, which the middleware checks first.
 */
export const OWN_LIMIT_OPERATIONS: ReadonlySet<string> = new Set([
  'cancelTrackedShopOrder',
  'logIn',
  'logOut',
  'signUp',
  'resendEmailVerification',
  'requestPasswordReset',
  'resetPassword',
  'changePassword',
  'revokeAllSessions',
  'updateMe',
  'updateShopProfile',
  'startTotpEnrollment',
  'placeOrder',
  'lookupOrder',
  'addCartItem',
  'createMediaUpload',
  'viewChatPhoto',
  'viewShopChatPhoto',
  'receiveCourierCallback',
  'receivePaymentWebhook',
])

/*
 * The route names of the three live-update routes of Transmit (the event
 * stream, the subscribe and the unsubscribe), given once here. start/routes/live.ts
 * names each route by them, and `IP_LIMIT_OPERATIONS` limits each by them, so a
 * name cannot drift between the two.
 */
export const LIVE_ROUTE_NAMES = {
  events: 'live.events',
  subscribe: 'live.subscribe',
  unsubscribe: 'live.unsubscribe',
} as const

/*
 * The public reads that a per-network row of docs/06 §9.1 names, with that
 * row: the API limits middleware charges them on the client network
 * (`clientNetwork`), whether a user is signed in or not, instead of
 * `api_user` (M1 part 6b). The location cascades are on `catalog_ip`, and
 * so are the category tree and the filterable attributes (R1-S part 3a) and
 * the listing (part 3b) and the product (part 3c), and the public shop
 * (`getPublicShop`, FR-SHOP-016). The three live-update routes (Transmit, chat part C1)
 * are here too, on `live_ip`, under `LIVE_ROUTE_NAMES`: they are not
 * operations of docs/openapi.yaml, and every route of the library must be
 * named there and in this map, or it would run unlimited.
 */
export const IP_LIMIT_OPERATIONS: ReadonlyMap<string, RateLimitName> = new Map<
  string,
  RateLimitName
>([
  ['listProvinces', 'catalog_ip'],
  ['listDistricts', 'catalog_ip'],
  ['listLocalLevels', 'catalog_ip'],
  ['lookUpAddress', 'place_lookup_ip'],
  ['searchPlaces', 'place_search_ip'],
  ['listCategories', 'catalog_ip'],
  ['listAttributes', 'catalog_ip'],
  ['listProducts', 'catalog_ip'],
  ['getProduct', 'catalog_ip'],
  ['getPublicShop', 'catalog_ip'],
  // The Transmit routes of start/routes/live.ts: they have no operationId, so route names.
  ...Object.values(LIVE_ROUTE_NAMES).map((name): [string, RateLimitName] => [name, 'live_ip']),
])

/*
 * The operations whose own per-user row of docs/06 §9.1 is charged by the API
 * limits middleware, before the route's middleware, the controller and the validator, so a
 * refused call (403, 404, 422, 428) takes a point too and a loop of them
 * meets 429 (R1-S part 1b review). Each is also in `OWN_LIMIT_OPERATIONS`,
 * so `api_user` never charges it. Two writes were here first: `updateShopProfile`'s
 * `shop_profile_update`, and `updateMe`'s `profile_update`, which joined
 * on 2026-12-07 (06 note 88) after being taken inside its action, after the
 * validator (06 note 64). The two chat photo views joined with chat part C5, and they are reads:
 * a signed-in reader takes `chat_photo_view` here and no `api_user`, and a guest, who has no
 * user, takes it in the controller (`admitChatCaller`).
 */
export const USER_LIMIT_OPERATIONS: ReadonlyMap<string, RateLimitName> = new Map([
  ['updateShopProfile', 'shop_profile_update'],
  ['updateMe', 'profile_update'],
  ['viewChatPhoto', 'chat_photo_view'],
  ['viewShopChatPhoto', 'chat_photo_view'],
])
