import { randomInt } from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import type { CourierComment } from '#modules/logistics/providers/courier_provider'
import { courierWorld, type CourierWorld } from '#tests/support/courier'

/*
 * What the tests of the comments on an order share (docs/04a §11.10; docs/05 §6.3 "Comments";
 * vendor workspace part V4b): a parcel the courier has on its books, the rows as the job left
 * them, and a comment as the courier's own list has it.
 */
export type CommentedParcel = CourierWorld & { externalId: string }

// An accepted order whose parcel is booked with the shop's courier account, under a number of its own.
export async function parcelWithCourier(
  options: Parameters<typeof courierWorld>[0] = {}
): Promise<CommentedParcel> {
  const world = await courierWorld(options)
  const externalId = String(randomInt(100_000_000, 1_000_000_000))
  await db
    .from('shipments')
    .where('id', world.shipmentId)
    .update({
      status: 'booked',
      logistics_account_id: world.accountId,
      pickup_address_id: world.addressId,
      merchant_reference: `${world.shopOrder.number}-S1`,
      cod_amount_minor: 110000,
      external_shipment_id: externalId,
      booked_at: db.raw('now()'),
    })
  return { ...world, externalId }
}

export type CommentRow = {
  id: string
  audience: string
  author_type: string
  author_user_id: string | null
  body: string | null
  posting_state: string | null
  post_attempted_at: Date | null
  external_id: string | null
  written_at: Date
}

export const commentRows = (world: CourierWorld): Promise<CommentRow[]> =>
  db
    .from('shop_order_comments')
    .where('shop_order_id', world.shopOrder.id)
    .orderBy([{ column: 'written_at' }, { column: 'id' }])

// A comment that waits to be posted, as `addShopOrderComment` leaves it, `secondsAgo` old.
export async function waitingComment(world: CourierWorld, body: string, secondsAgo = 0) {
  const [row] = await db
    .table('shop_order_comments')
    .insert({
      shop_id: world.shopId,
      shop_order_id: world.shopOrder.id,
      shipment_id: world.shipmentId,
      audience: 'courier',
      author_type: 'shop',
      author_user_id: world.ownerId,
      body,
      posting_state: 'pending',
      written_at: new Date(Date.now() - secondsAgo * 1000),
    })
    .returning('id')
  return row.id as string
}

export const teamNote = async (world: CourierWorld, body: string) => {
  const [row] = await db
    .table('shop_order_comments')
    .insert({
      shop_id: world.shopId,
      shop_order_id: world.shopOrder.id,
      audience: 'team',
      author_type: 'shop',
      author_user_id: world.ownerId,
      body,
    })
    .returning('id')
  return row.id as string
}

// A comment in the courier's list, by its staff unless `byShop`, `secondsAgo` old.
export const inCourierList = (
  externalId: string,
  body: string,
  { byShop = false, secondsAgo = 0 }: { byShop?: boolean; secondsAgo?: number } = {}
): CourierComment => ({
  externalId,
  byShop,
  body,
  writtenAt: new Date(Date.now() - secondsAgo * 1000),
})
