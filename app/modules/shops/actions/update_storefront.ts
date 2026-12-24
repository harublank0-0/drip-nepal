import { DomainError, VersionConflict } from '#exceptions/domain_error'
import { InvariantViolation } from '#exceptions/programming_errors'
import { recordAudit } from '#modules/audit/actions/record_audit'
import { shippingConfigured } from '#modules/logistics/queries'
import type { Actor } from '#modules/platform/actor'
import { sendJob } from '#modules/platform/jobs'
import { withTx } from '#modules/platform/tx'
import { shopGateAllows } from '#modules/shops/permissions'
import { sellerShop, type SellerContext, type SellerShopRow } from '#modules/shops/queries'

/*
 * `updateStorefront` (proposed, docs/06 §13.8, §8; 01 FR-SHOP-016), the shops
 * entry action: publishes the shop's own storefront or takes it back to a draft,
 * and turns "Show in marketplace" on or off. The two are independent: a published
 * store can always be shopped by its link, and the marketplace lists it only while
 * the second is on too (`STORES_SHOWN`). Identity-free, as `updateShopProfile`: the
 * controller has checked `shop.profile.manage`, the status gate and the members.
 *
 * In one transaction:
 * 1. The shop row is locked `FOR NO KEY UPDATE` (level 0 of docs/05 §4.4) and read.
 * 2. The status gate again on the locked row, else 403 `SHOP_NOT_ACTIVE`.
 * 3. ⟳: the locked `version` must equal the `If-Match` version, else 412
 *    `VERSION_CONFLICT` with `current`, the shop as `getSellerShop` shows it.
 * 4. A store goes live only when it can deliver (`shippingConfigured`), since
 *    checkout could price no address otherwise: else 422 `required` on `shipping`.
 *    The rest of a store's identity is never missing: its columns are NOT NULL, and
 *    an active shop holds an agreement (INV-18).
 * 5. What differs is written with `version + 1` by compare-and-set. A request that
 *    changes nothing writes nothing and keeps the version, so publishing twice keeps
 *    the first time.
 * 6. One `shop.storefront_update` audit row (proposed, docs/04a §15.3) with the from
 *    and to of each, and `catalog.generate_sitemap`, sent in the same transaction,
 *    because the sitemap is the one copy of what the marketplace lists; every other
 *    surface reads the two columns when it answers.
 *
 * Nothing here touches a product, its stock, a cart or an order: a store taken back to
 * a draft sells nothing new, and its open orders go on.
 */
export type UpdateStorefrontCommand = {
  // The shop `seller_context` resolved, with the caller's place in it.
  shop: SellerContext
  // From `If-Match`; -1 for a tag that names no version (06 §8).
  expectedVersion: number
  changes: { published?: boolean; marketplaceListed?: boolean }
}

type LockedShop = {
  status: string
  suspension_mode: string | null
  version: number
  storefront_published_at: Date | null
  marketplace_listed: boolean
}

export async function updateStorefront<T extends Record<string, unknown>>(
  command: UpdateStorefrontCommand,
  context: { actor: Actor; present: (row: SellerShopRow) => T }
): Promise<T> {
  const { shop, changes } = command
  const { actor } = context
  if (!actor.userId) throw new InvariantViolation('updateStorefront needs the acting user')

  return withTx(async (trx) => {
    const locked = await trx.rawQuery<{ rows: LockedShop[] }>(
      `SELECT status, suspension_mode, version, storefront_published_at, marketplace_listed
         FROM shops WHERE id = ? FOR NO KEY UPDATE`,
      [shop.id]
    )
    const row = locked.rows[0]
    // `seller_context` has just found the shop, and shops are never deleted while members remain.
    if (!row) throw new DomainError('NOT_FOUND')

    const lockedShop = { ...shop, status: row.status, suspensionMode: row.suspension_mode }
    if (!shopGateAllows(lockedShop, 'storefront')) {
      throw new DomainError('SHOP_NOT_ACTIVE', {
        extensions: { shop_status: row.status, suspension_mode: row.suspension_mode },
      })
    }

    const present = async () => {
      const current = await sellerShop(shop.id, { client: trx })
      if (!current) throw new InvariantViolation('the locked shop could not be read')
      return context.present(current)
    }
    if (row.version !== command.expectedVersion) throw new VersionConflict(await present())

    const wasPublished = row.storefront_published_at !== null
    const published = changes.published ?? wasPublished
    const listed = changes.marketplaceListed ?? row.marketplace_listed
    if (published === wasPublished && listed === row.marketplace_listed) return present()

    if (published && !wasPublished && !(await shippingConfigured(shop.id, { client: trx }))) {
      throw new DomainError('VALIDATION_FAILED', {
        detail: 'Your store is not ready to publish.',
        errors: [
          {
            field: 'shipping',
            code: 'required',
            message: 'Set up where you deliver and your delivery rates first.',
          },
        ],
      })
    }

    const updated: { id: string }[] = await trx
      .from('shops')
      .where({ id: shop.id, version: row.version, status: row.status })
      .update(
        {
          ...(published === wasPublished
            ? {}
            : { storefront_published_at: published ? trx.knexRawQuery('now()') : null }),
          marketplace_listed: listed,
          version: trx.knexRawQuery('version + 1'),
          updated_at: trx.knexRawQuery('now()'),
        },
        ['id']
      )
    // The row is locked and was read with this version and status, so the update cannot miss.
    if (updated.length !== 1) throw new InvariantViolation('the locked shop was not updated')

    await recordAudit(trx, {
      actorType: actor.type,
      actorUserId: actor.userId,
      actorRole: actor.role,
      action: 'shop.storefront_update',
      subjectType: 'shop',
      subjectId: shop.id,
      shopId: shop.id,
      requestId: actor.requestId,
      ipHash: actor.ipHash ?? null,
      changes: {
        ...(published === wasPublished ? {} : { published: { from: wasPublished, to: published } }),
        ...(listed === row.marketplace_listed
          ? {}
          : { marketplace_listed: { from: row.marketplace_listed, to: listed } }),
      },
    })
    await sendJob(trx, 'catalog.generate_sitemap', {
      request_id: actor.requestId,
      causation_id: null,
    })
    return present()
  })
}
