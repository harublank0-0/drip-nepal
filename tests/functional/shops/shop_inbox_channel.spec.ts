import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import {
  SHOP_INBOX_CHANNEL,
  shopInboxChannel,
  shopInboxFollowable,
} from '#modules/messaging/queries'
import { sellerContextById } from '#modules/shops/queries'
import { UserFactory } from '#database/factories/user_factory'
import { addMember, createOwnerShop, setShopStatus, type OwnerShop } from '#tests/support/shops'

/*
 * Who may follow a shop's chat inbox channel, `chat/shops/{shopId}` (docs/07
 * §4.5; 01 FR-SHOP-015, proposed), at function level:
 * - T-SHOP-011: `shopInboxFollowable` is true for the owner, a manager and an
 *   order fulfiller of an `active` shop (`shop.messages.reply`), false for a
 *   catalog editor, a viewer, a removed member, another shop's owner, an
 *   unknown shop and a value that is not a UUID (which runs no query:
 *   PostgreSQL would refuse the text, so an answer proves it); in a
 *   `suspended` shop, in either mode, the owner, a manager and a fulfiller may,
 *   in a `closed` one nobody, and in a `pending_review` or `rejected` one the
 *   owner only (the `shop.member` column of 07 §4.4). `sellerContextById`
 *   gives `resolveSellerContext`'s answer for an ID.
 * The shop shown in each test is made through the real owner action, and the
 * rows vanish with the test's transaction.
 */

type Status = Parameters<typeof setShopStatus>[1]
type Mode = Parameters<typeof setShopStatus>[2]

const MAY = ['owner', 'manager', 'order_fulfiller']

// The owner, or a new active member holding `role`.
async function userFor(shop: OwnerShop, role: string) {
  return role === 'owner' ? shop.ownerId : addMember(shop.shopId, role)
}

test.group('T-SHOP-011 who may follow a shop’s inbox', () => {
  test('T-SHOP-011 the channel name is chat/shops/ and the shop ID', async ({ assert }) => {
    const shopId = randomUUID()
    assert.equal(SHOP_INBOX_CHANNEL, 'chat/shops/:shopId')
    assert.equal(shopInboxChannel(shopId), `chat/shops/${shopId}`)
  })

  test('T-SHOP-011 the {role} of an active shop may follow its inbox')
    .with([{ role: 'owner' }, { role: 'manager' }, { role: 'order_fulfiller' }])
    .run(async ({ assert }, { role }) => {
      const shop = await createOwnerShop()
      assert.isTrue(await shopInboxFollowable(await userFor(shop, role), shop.shopId))
    })

  test('T-SHOP-011 the {role} of an active shop may not follow its inbox')
    .with([{ role: 'catalog_editor' }, { role: 'viewer' }])
    .run(async ({ assert }, { role }) => {
      const shop = await createOwnerShop()
      assert.isFalse(await shopInboxFollowable(await userFor(shop, role), shop.shopId))
    })

  test('T-SHOP-011 a removed member may not, whatever the role', async ({ assert }) => {
    const shop = await createOwnerShop()
    for (const role of MAY.slice(1)) {
      const removedId = await addMember(shop.shopId, role, 'removed')
      assert.isFalse(await shopInboxFollowable(removedId, shop.shopId), role)
    }
  })

  test('T-SHOP-011 another shop’s owner and a user with no shop may not', async ({ assert }) => {
    const shop = await createOwnerShop()
    const other = await createOwnerShop()
    const stranger = await UserFactory.create()
    assert.isFalse(await shopInboxFollowable(other.ownerId, shop.shopId))
    assert.isFalse(await shopInboxFollowable(stranger.id, shop.shopId))
    // Membership of one shop gives nothing in another.
    const manager = await addMember(other.shopId, 'manager')
    assert.isFalse(await shopInboxFollowable(manager, shop.shopId))
    assert.isTrue(await shopInboxFollowable(manager, other.shopId))
  })

  test('T-SHOP-011 an unknown shop and a malformed ID may not, and a malformed ID runs no query', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    assert.isFalse(await shopInboxFollowable(shop.ownerId, randomUUID()))
    // Any of these would make PostgreSQL refuse the text if it reached the query.
    for (const value of ['not-a-uuid', '', 'a\u0000b', `${shop.shopId}x`, shop.slug]) {
      assert.isFalse(await shopInboxFollowable(shop.ownerId, value), JSON.stringify(value))
    }
  })

  const STATUSES: { status: Status; mode: Mode; allowed: string[] }[] = [
    { status: 'suspended', mode: 'fulfill_existing', allowed: MAY },
    { status: 'suspended', mode: 'frozen', allowed: MAY },
    { status: 'closed', mode: null, allowed: [] },
    { status: 'pending_review', mode: null, allowed: ['owner'] },
    { status: 'rejected', mode: null, allowed: ['owner'] },
  ]

  test('T-SHOP-011 the roles that may follow the inbox of a {status} shop, mode {mode}')
    .with(STATUSES)
    .run(async ({ assert }, { status, mode, allowed }) => {
      const shop = await createOwnerShop()
      const users = new Map<string, string>()
      for (const role of MAY) users.set(role, await userFor(shop, role))
      await setShopStatus(shop.shopId, status, mode)
      for (const [role, userId] of users) {
        assert.equal(
          await shopInboxFollowable(userId, shop.shopId),
          allowed.includes(role),
          `${status} ${role}`
        )
      }
    })

  test('T-SHOP-011 sellerContextById finds the owner and an active member by ID, never as a redirect', async ({
    assert,
  }) => {
    const shop = await createOwnerShop()
    const owner = await sellerContextById(shop.shopId, shop.ownerId)
    assert.deepInclude(owner, {
      id: shop.shopId,
      slug: shop.slug,
      status: 'active',
      actor: 'owner',
      viaRedirect: false,
    })
    assert.isNull(owner?.suspensionMode)
    const memberId = await addMember(shop.shopId, 'viewer')
    assert.deepInclude(await sellerContextById(shop.shopId, memberId), {
      id: shop.shopId,
      actor: 'viewer',
      viaRedirect: false,
    })
    const removedId = await addMember(shop.shopId, 'manager', 'removed')
    assert.isNull(await sellerContextById(shop.shopId, removedId))
    assert.isNull(await sellerContextById(randomUUID(), shop.ownerId))
    assert.isNull(await sellerContextById('not-a-uuid', shop.ownerId))
  })
})
