import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { DomainError } from '#exceptions/domain_error'
import { InvariantViolation } from '#exceptions/programming_errors'
import { chatProductOfShop } from '#modules/catalog/queries'
import type { ChatCustomer } from '#modules/messaging/domain/chat_customer'
import type { ConversationStartedFrom } from '#modules/messaging/domain/vocabularies'
import { assertCustomerMayWrite } from '#modules/messaging/internal/blocks'
import { takeChatMessagePoint } from '#modules/messaging/internal/chat_message_limit'
import { lockKnownVisitor, makeVisitorRow } from '#modules/messaging/internal/chat_visitor'
import { takeOverConversation, whereCustomer } from '#modules/messaging/internal/customer_scope'
import {
  appendMessage,
  messageHolding,
  NEXT_CREATED_AT,
} from '#modules/messaging/internal/messages'
import { claimPhotos, everyPhotoUnavailable } from '#modules/messaging/internal/message_photos'
import {
  takeAccountStartPoints,
  takeGuestStartPoints,
  type StartOrigin,
  type StartPoints,
} from '#modules/messaging/internal/start_limits'
import {
  conversationMessage,
  newestConversationIdWith,
  repeatedStartMessage,
  type ConversationMessageRow,
} from '#modules/messaging/queries'
import { customerShopOrderRef } from '#modules/orders/queries'
import { currentLegalVersions } from '#modules/platform/legal_documents'
import { withTx } from '#modules/platform/tx'
import { shopIdBySlug, shopIsActive, storefrontPublished } from '#modules/shops/queries'

/*
 * `startConversation` (docs/06 §13.8; 04a §14.4, §14.5, §14.6; 01 FR-SHOP-015, 02 J-21, J-22; chat
 * parts C2 and C3): a customer asks an `active` shop, in a new conversation or in the newest one
 * they already have with it. The customer is a signed-in user or a guest browser, which may be one
 * that no row names yet (`new_guest`, with the hash of the token its cookie holds: a start with no
 * well-formed cookie is 401 in the controller and never gets here). Not ⚷ (06 §7.7): the
 * `client_message_id` makes a retry safe. The controller has checked the caller, the chat switch
 * and the body; this action checks what needs the database, in this order. Both ownership
 * lookups, the retry's and the newest conversation, go through `whereCustomer` (07 §4.6,
 * T-SEC-046), so a start never reaches, answers or writes in another customer's conversation,
 * whatever `client_message_id` it sends:
 *
 * 1. The shop by its current slug, in any status, else 404 `NOT_FOUND`.
 * 2. A retry: a plain read for a message with this `client_message_id` in the customer's
 *    conversations with that shop (a `new_guest` has none). Found, it is the answer (`created`
 *    false), and nothing is written or sent, whatever has changed since the first call: the shop's
 *    status, the product's listing or the shop order (06 §13.8).
 * 3. The shop is `active` and its storefront is published (01 FR-SHOP-016), else the same 404, as
 *    `getPublicShop` answers, so a draft store cannot be told from an unknown slug. A start from
 *    `order` needs no published storefront: the customer's open order goes on when the shop takes
 *    its store back to a draft, and an order that is not theirs is the same 404 (step 4).
 * 4. The item, which must agree with the entry point (`product` with a product, `order` with a
 *    shop order, `cart` and `checkout` with none; a bug of the caller otherwise, since the
 *    controller refuses the others with 422). A product must be listed in that shop
 *    (`chatProductOfShop`), else 422 on `item.product_public_id`. A shop order must be one of the
 *    caller's own orders, in that shop, that the shop can see (`customerShopOrderRef`, 07 §5.2
 *    rule 0): an account's order for a signed-in user, a guest order whose number the browser's
 *    session lists (`guestOrderNumbers`) for a guest; else 404 with the body of an unknown number
 *    (T-SEC-006). The reads run before the transaction: a card shows live values when it is read,
 *    and the composite keys of `conversation_messages` refuse a product or shop order of another
 *    shop whatever happens in between.
 * 5. The photos (chat part C5), for a start that would create a conversation: the customer reaches
 *    none with the shop (a plain read, `newestConversationIdWith`; a browser that no row names has
 *    none), so every photo is refused, 422 `photo_unavailable` on every `photo_ids.<index>` in
 *    request order, after the guest's contact is checked (a guest without one is refused for it
 *    first, as the transaction would) and before any limit point is taken, with nothing written:
 *    no conversation, no message, no browser row. The first message of a conversation is text
 *    only (06 §13.8 "Photos"). A start that reuses the conversation checks its photos in the
 *    transaction (step 7), as `sendMessage` does.
 * 6. The start limits, outside the transaction (06 §9.1, ruling R12: the limiter's store takes a
 *    connection of its own, which a call inside the transaction would wait for while holding one).
 *    A plain read in the caller's scope (`newestConversationIdWith`): when the customer reaches a
 *    conversation with the shop, or step 2 found its message, no point of the start limits is
 *    taken. A guest that reaches one takes instead a point of that conversation's messages
 *    (`chat_message_chat`, chat part C6; 429, nothing written), which never goes back; the
 *    transaction reads the newest conversation again, and should it be another than the one this
 *    read saw, the point stays where it was taken, which is accepted. A retry that step 2
 *    answered has taken none, and a start that creates a conversation takes none. Otherwise a
 *    signed-in user takes the point of `chat_start_user` (chat part C6), and a guest, when `guest`
 *    is present, the one of `chat_start_guest` and then the one of `chat_start_guest_ip` (429,
 *    nothing written). The points are given back when a limit refuses, when the transaction ends
 *    without creating a conversation (a reuse or a repeat that the plain read could not see yet)
 *    and when it fails. A start that took no point of the start limits because that read saw a
 *    conversation, and whose transaction then makes one since the conversation left the caller
 *    while it waited (step 7), takes none either (06 §9.1). A duplicate sent while the first start
 *    still runs can be refused at a limit's last point; its next retry finds the first message.
 *    The caller's limits on messages are not these: the controller takes them before this action
 *    runs, for every start.
 * 7. One transaction. A guest's browser row first: a `new_guest` inserts it by the token's hash
 *    (`INSERT … ON CONFLICT (token_hash) DO NOTHING`) and reads it back, a known guest's row is
 *    read, and each is locked `FOR KEY SHARE` so that a sign-in cannot delete it before the
 *    commit; a row that is gone is 401. Then an advisory lock on the pair (shop, customer), the
 *    customer being the user or the browser row, so two starts at once, a first start sent again
 *    after a lost answer included, make one conversation (04a §14.4 "Locks"). Then the
 *    customer's newest conversation with the shop, read again under the lock, since chat part C3
 *    can give a pair two, and locked `FOR UPDATE`: reused (`created` false, `started_from`
 *    untouched), or a new one is made with `started_from` the entry point (`created` true). The
 *    statement is `ORDER BY … LIMIT 1 FOR UPDATE`, so when its row left the caller's scope while
 *    the start waited for the lock (a sign-in moved it into an account, or the shop blocked it and
 *    the block does not follow this customer, 07 §4.6), the scope is checked
 *    against the row again once the lock is granted and the statement goes on to the next
 *    conversation the caller still reaches: an older one is reused, and a new one is made only
 *    when there is none (04a §14.4 "Locks"). Such a start is one of five kinds of transaction that
 *    can lock more than one conversation. The delete of a browser's row, the move, a right email
 *    code (`verifyChatCode`) and the customer's block (`setConversationBlock`) take them in `id`
 *    order: PostgreSQL keeps the start's lock on the row that failed the check, and the start takes
 *    the next one newest first. So it could in theory deadlock: two starts of two browsers that
 *    share a verified email, or in which links in emails have opened the same conversations, while
 *    a move commits; or a start whose newest chat the shop blocks while the customer's own block
 *    holds an older one. `withTx` retries the one that is cancelled, and that run no longer locks a
 *    chat that has left its caller. In a reused conversation a `client_message_id` it already holds
 *    returns that first message and writes nothing, not even a card: the read of step 2 cannot see
 *    a first call that has not committed, so two identical starts at once meet here. Else no block
 *    may stand (chat part C6; `assertCustomerMayWrite`): of either side on this conversation, or of
 *    the shop on another of the customer's with it, 403 `CHAT_BLOCKED`, with no photo claimed, no
 *    card written and no chat taken over. A start that makes a conversation needs no such check:
 *    the customer reaches none with the shop, so none of theirs is blocked. Then the photos are
 *    claimed under the row's lock (`claimPhotos`: of this conversation and the customer's side,
 *    unsent, `ready` and in time, else 422 on every failing index), and for a browser that reaches
 *    the conversation only through the email it has verified or a link in an email, the
 *    conversation becomes this browser's (`takeOverConversation`, 07 §4.6), before anything is
 *    written in it; then the item card goes in before the message, unless the conversation's latest
 *    card is the same product or shop order, and then the message (`appendMessage`: its photos, the
 *    times, the read mark and the signals). Where no conversation is left to reuse, the transaction
 *    creates one, and then a photo is refused for every index as in step 5, since the conversation
 *    moved away from the customer after the plain read. Nothing in it takes a second connection:
 *    every read uses `trx`.
 * 8. Only a start that creates a conversation for a guest needs `guest` (06 §13.8 "Guests").
 *    Without it a known browser is 422 `required` on `guest`, and a browser whose row this very
 *    call made is 401 (it took no point: step 6 needs `guest`). The conversation records the
 *    guest's name, email (lower case), the server's time of the 18+ confirmation and the privacy
 *    notice's current version, and the browser as `started_visitor_id`; a guest's messages have
 *    no author user. It also records that the address is proved (`guest_email_proved_at`) when
 *    the browser has already verified the address that was typed (docs/07 §4.6 "What proves a
 *    guest's address"; chat part C4), and not otherwise.
 *
 * `created` says whether the conversation is new (201) or reused (200), whether or not a message
 * was added. The answer is the message, read in the same transaction (a retry's, by its own single
 * read), so a conversation that leaves the caller after the commit cannot turn it into an error.
 * The controller sets or renews the guest's cookie only once this action has answered.
 */
export type EntryPoint = ConversationStartedFrom
export type ChatItemInput =
  | { type: 'product'; productPublicId: string }
  | { type: 'order'; shopOrderNumber: string }

// A guest browser whose `dn_chat` token no row holds yet: its row is made in the start's
// transaction.
export type NewGuest = { kind: 'new_guest'; tokenHash: Buffer }
export type StartCustomer = ChatCustomer | NewGuest

// What a guest typed, after the validator: the name in NFC, the email in lower case.
export type GuestContact = { name: string; email: string }

export type StartConversationCommand = {
  customer: StartCustomer
  // Null for a signed-in user, and for a guest who left it out; only a creation needs it.
  guest: GuestContact | null
  // The numbers of the orders this browser's session placed or looked up (07 §3.2): the guest
  // orders a card may attach. Empty for a signed-in user.
  guestOrderNumbers: readonly string[]
  // Where a guest's start comes from, for the two limits on new chats; null for a signed-in user.
  origin: StartOrigin | null
  shopSlug: string
  entryPoint: EntryPoint
  item: ChatItemInput | null
  clientMessageId: string
  // Null for photos alone (chat part C5), which a start takes only when it reuses a conversation.
  body: string | null
  // At most 5 different IDs, in the order the photos show; none (or empty) for a text alone.
  photoIds?: readonly string[]
  // The request that made the call, for the check of a reply email (docs/09 §7.4).
  requestId?: string | null
}

export type StartedConversation = {
  created: boolean
  conversationId: string
  message: ConversationMessageRow
}

type ItemRef = { kind: 'product'; productId: string } | { kind: 'order'; shopOrderId: string }

async function resolveItem(
  command: StartConversationCommand,
  shopId: string
): Promise<ItemRef | null> {
  const { entryPoint, item, customer } = command
  if (entryPoint === 'product' && item?.type === 'product') {
    const product = await chatProductOfShop(shopId, item.productPublicId)
    if (!product) {
      throw new DomainError('VALIDATION_FAILED', {
        detail: 'Some fields need attention.',
        errors: [
          {
            field: 'item.product_public_id',
            code: 'not_listed',
            message: 'This product is not for sale in this shop.',
          },
        ],
      })
    }
    return { kind: 'product', productId: product.productId }
  }
  if (entryPoint === 'order' && item?.type === 'order') {
    const buyer =
      customer.kind === 'user'
        ? { userId: customer.userId }
        : { guestOrderNumbers: command.guestOrderNumbers }
    const order = await customerShopOrderRef(buyer, shopId, item.shopOrderNumber)
    if (!order) throw new DomainError('NOT_FOUND')
    return { kind: 'order', shopOrderId: order.shopOrderId }
  }
  if ((entryPoint === 'cart' || entryPoint === 'checkout') && item === null) return null
  throw new InvariantViolation('the item of a new conversation does not agree with its entry point')
}

// Whether the conversation's newest card is this product or shop order (a card is a row of kind
// `item`).
async function latestCardIs(trx: TransactionClientContract, conversationId: string, item: ItemRef) {
  const latest: { product_id: string | null; shop_order_id: string | null } | null = await trx
    .from('conversation_messages')
    .where({ conversation_id: conversationId, kind: 'item' })
    .orderBy([
      { column: 'created_at', order: 'desc' },
      { column: 'id', order: 'desc' },
    ])
    .select('product_id', 'shop_order_id')
    .first()
  if (!latest) return false
  return item.kind === 'product'
    ? latest.product_id === item.productId
    : latest.shop_order_id === item.shopOrderId
}

/*
 * An item card, just before its message and in the same transaction (04a §14.5): it holds one
 * reference and nothing else, moves no time and sends no signal. The shop is the locked
 * conversation's, and the composite keys refuse a product or shop order of another shop. A
 * guest's card has no author user, as a guest's message has none. Its `created_at` is worked out
 * as a message's is, under the row's lock, so its message comes after it also when the clock has
 * stepped back.
 */
async function addCard(
  trx: TransactionClientContract,
  conversation: { id: string; shopId: string },
  authorUserId: string | null,
  item: ItemRef
) {
  await trx
    .knexQuery()
    .table('conversation_messages')
    .insert({
      conversation_id: conversation.id,
      shop_id: conversation.shopId,
      author_side: 'customer',
      author_user_id: authorUserId,
      kind: 'item',
      product_id: item.kind === 'product' ? item.productId : null,
      shop_order_id: item.kind === 'order' ? item.shopOrderId : null,
      created_at: trx.knexRawQuery(NEXT_CREATED_AT, [conversation.id]),
    })
}

/*
 * The customer as the transaction sees it (`whereCustomer` takes a `ChatCustomer`). A guest's row
 * is locked `FOR KEY SHARE` until the commit (`lockVisitor`), which a delete of it (the sign-in of
 * that browser) must wait for, and which the conversation's foreign key to it needs anyway: a row
 * deleted after the controller found it answers 401 here, not a foreign key error. The email the
 * browser has verified and the conversations that links have opened in it are the ones this read
 * gives, not the controller's, since a code may have been verified, or a link pressed, in another
 * tab meanwhile. A `new_guest` makes its row first (`makeVisitorRow`), which
 * waits for a first start of the same browser that has not committed, then reads it, so two first
 * starts and a first start sent again meet one row. `rowMade` says whether this call made it. A
 * signed-in user comes back as they are.
 */
async function customerIn(
  trx: TransactionClientContract,
  customer: StartCustomer
): Promise<{ customer: ChatCustomer; rowMade: boolean }> {
  if (customer.kind === 'user') return { customer, rowMade: false }
  let rowMade = false
  if (customer.kind === 'new_guest') rowMade = await makeVisitorRow(trx, customer.tokenHash)
  const row = await lockKnownVisitor(
    trx,
    customer.kind === 'new_guest' ? { tokenHash: customer.tokenHash } : { id: customer.visitorId },
    'key_share'
  )
  return {
    customer: {
      kind: 'guest',
      visitorId: row.id,
      verifiedEmail: row.verifiedEmail,
      openedIds: row.openedIds,
    },
    rowMade,
  }
}

// The contact a creation needs from a guest, else the refusal of 06 §13.8 "Guests".
function contactOf(command: StartConversationCommand, rowMade: boolean): GuestContact {
  if (command.guest) return command.guest
  // A browser that no row named has chatted nowhere: it is not known, so 401, with no row left
  // behind.
  if (rowMade) throw new DomainError('UNAUTHENTICATED', { detail: 'Please log in to continue.' })
  throw new DomainError('VALIDATION_FAILED', {
    detail: 'Some fields need attention.',
    errors: [{ field: 'guest', code: 'required', message: 'This field is required.' }],
  })
}

export async function startConversation(
  command: StartConversationCommand
): Promise<StartedConversation> {
  const shopId = await shopIdBySlug(command.shopSlug)
  if (!shopId) throw new DomainError('NOT_FOUND')
  if (command.customer.kind !== 'new_guest') {
    const retried = await repeatedStartMessage(command.customer, shopId, command.clientMessageId)
    if (retried) return { created: false, ...retried }
  }
  if (!(await shopIsActive(shopId))) throw new DomainError('NOT_FOUND')
  if (command.entryPoint !== 'order' && !(await storefrontPublished(shopId))) {
    throw new DomainError('NOT_FOUND')
  }
  const item = await resolveItem(command, shopId)

  const photoIds = command.photoIds ?? []
  await refuseBeforeCreating(command, shopId, photoIds)

  // The start limits, or a guest's limit on the chat it reuses, before the transaction (ruling R12).
  let points: StartPoints | null = null
  if (command.customer.kind === 'user') {
    const reuses = await newestConversationIdWith(command.customer, shopId)
    if (!reuses) points = await takeAccountStartPoints(command.customer.userId)
  } else {
    const reused =
      command.customer.kind === 'guest'
        ? await newestConversationIdWith(command.customer, shopId)
        : null
    if (reused) {
      await takeChatMessagePoint(reused)
    } else if (command.guest) {
      if (!command.origin)
        throw new InvariantViolation('a guest start has no origin for its limits')
      points = await takeGuestStartPoints(command.origin)
    }
  }

  let started: StartedConversation
  try {
    started = await startInTransaction(command, shopId, item)
  } catch (error) {
    await points?.giveBack()
    throw error
  }
  // A reuse or a repeat that the plain read could not see made no conversation: no point.
  if (!started.created) await points?.giveBack()
  return started
}

/*
 * A start that would create a conversation takes no photo (06 §13.8 "Order of checks on a start"
 * step 8): a plain read says whether the customer reaches a conversation with the shop, and when
 * none, every photo is refused. A guest's contact is asked first (step 7 of the order), as the
 * transaction asks it, so a guest without one is refused for that and not for the photos. This runs
 * before the limits, so a refused start takes no point and, being before the transaction, makes no
 * browser row. The transaction checks the same again under its lock, which a conversation that
 * left the customer after this read needs.
 */
async function refuseBeforeCreating(
  command: StartConversationCommand,
  shopId: string,
  photoIds: readonly string[]
) {
  if (photoIds.length === 0) return
  const { customer } = command
  const reaches =
    customer.kind === 'new_guest' ? null : await newestConversationIdWith(customer, shopId)
  if (reaches) return
  if (customer.kind !== 'user') contactOf(command, customer.kind === 'new_guest')
  throw everyPhotoUnavailable(photoIds)
}

async function startInTransaction(
  command: StartConversationCommand,
  shopId: string,
  item: ItemRef | null
): Promise<StartedConversation> {
  const photoIds = command.photoIds ?? []
  return withTx(async (trx) => {
    const { customer, rowMade } = await customerIn(trx, command.customer)
    const customerKey = customer.kind === 'user' ? customer.userId : customer.visitorId
    await trx.rawQuery('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', [
      `chat:start:${shopId}:${customerKey}`,
    ])
    const authorUserId = customer.kind === 'user' ? customer.userId : null
    // The customer's newest first, on `conversations_customer_idx`, or for a guest on
    // `conversations_visitor_idx`, `conversations_guest_email_idx` and, for what links in emails
    // have opened, `conversations_pkey`.
    const own = trx.from('conversations').where('shop_id', shopId)
    whereCustomer(own, customer)
    const newest: {
      id: string
      shop_id: string
      shop_blocked_at: Date | null
      customer_blocked_at: Date | null
    } | null = await own
      .orderBy([
        { column: 'last_message_at', order: 'desc' },
        { column: 'id', order: 'desc' },
      ])
      .forUpdate()
      .select('id', 'shop_id', 'shop_blocked_at', 'customer_blocked_at')
      .first()

    const answer = async (conversationId: string, messageId: string, created: boolean) => {
      const message = await conversationMessage({ customer }, conversationId, messageId, {
        client: trx,
      })
      if (!message) throw new InvariantViolation('the message just written was not found')
      return { created, conversationId, message }
    }

    if (newest) {
      const conversation = { id: newest.id, shopId: newest.shop_id }
      const repeated = await messageHolding(trx, newest.id, command.clientMessageId)
      if (repeated) return answer(newest.id, repeated, false)
      await assertCustomerMayWrite(trx, customer, {
        shopId: newest.shop_id,
        shopBlocked: newest.shop_blocked_at !== null,
        customerBlocked: newest.customer_blocked_at !== null,
      })
      // The photos are claimed under the row's lock and before anything is written or taken over.
      await claimPhotos(trx, conversation, 'customer', photoIds)
      // Reached only through its verified email or a link, the conversation becomes this browser's
      // (07 §4.6).
      await takeOverConversation(trx, newest.id, customer)
      if (item && !(await latestCardIs(trx, newest.id, item))) {
        await addCard(trx, conversation, authorUserId, item)
      }
      const message = await appendMessage(trx, conversation, {
        side: 'customer',
        authorUserId,
        clientMessageId: command.clientMessageId,
        body: command.body,
        photoIds,
        requestId: command.requestId,
      })
      return answer(newest.id, message.messageId, false)
    }

    // A creation. A guest needs a contact (06 §13.8 "Guests"), which the limits' step needed too.
    // Both times start equal (`conversations_last_message_check`), and the first message,
    // appended below, moves them to its own `created_at`.
    const now = trx.knexRawQuery('now()')
    let columns: Record<string, unknown>
    if (customer.kind === 'user') {
      columns = { customer_user_id: customer.userId }
    } else {
      const contact = contactOf(command, rowMade)
      columns = {
        started_visitor_id: customer.visitorId,
        guest_name: contact.name,
        guest_email: contact.email,
        guest_age_confirmed_at: now,
        guest_notice_version: currentLegalVersions().privacy,
        // A browser that has already verified the typed address starts its chat proved (docs/07
        // §4.6).
        guest_email_proved_at:
          customer.verifiedEmail?.toLowerCase() === contact.email.toLowerCase() ? now : null,
      }
    }
    // The first message of a conversation is text only: nothing has been written yet but a guest's
    // browser row, which the rollback takes (06 §13.8 "Photos").
    if (photoIds.length > 0) throw everyPhotoUnavailable(photoIds)
    const inserted = (await trx
      .knexQuery()
      .table('conversations')
      .insert({
        shop_id: shopId,
        ...columns,
        started_from: command.entryPoint,
        last_message_at: now,
        last_customer_message_at: now,
      })
      .returning(['id', 'shop_id'])) as { id: string; shop_id: string }[]
    const conversation = { id: inserted[0].id, shopId: inserted[0].shop_id }
    if (item) await addCard(trx, conversation, authorUserId, item)
    const message = await appendMessage(trx, conversation, {
      side: 'customer',
      authorUserId,
      clientMessageId: command.clientMessageId,
      body: command.body,
      requestId: command.requestId,
    })
    return answer(conversation.id, message.messageId, true)
  })
}
