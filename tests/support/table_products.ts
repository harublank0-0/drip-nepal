import { DateTime } from 'luxon'
import db from '@adonisjs/lucid/services/db'
import { ProductFactory } from '#database/factories/product_factory'
import type { ProductStatus } from '#modules/catalog/domain/product_status'

/*
 * Products and their variants in any state, written straight to the tables, for the tests of the
 * seller's product and stock tables (T-CAT-018, T-INV-010).
 */
// A product with its default variant. Times are the row's own, since no update follows.
export async function productOf(
  shopId: string,
  title: string,
  options: { status?: ProductStatus; updatedAt?: DateTime } = {}
) {
  const status = options.status ?? 'draft'
  const now = DateTime.now()
  const product = await ProductFactory.merge({
    shopId,
    title,
    status,
    // What a live product needs, so any status passes the table's own rules (04a §7.6).
    description: 'Woven in Kathmandu.',
    manufacturerName: 'Thulo Pasal Garments',
    warrantyText: 'No warranty',
    careAndPrecautions: 'Hand wash cold.',
    countryOfOrigin: 'NP',
    isImported: false,
    publishedAt: now,
    firstPublishedAt: now,
    submittedAt: now,
    rejectionReason: status === 'rejected' ? 'Photos do not show the product.' : null,
    ...(options.updatedAt ? { updatedAt: options.updatedAt } : {}),
  }).create()
  return product.id
}

// Another active variant of the product, with its stock.
let made = 0
export async function variantOf(
  shopId: string,
  productId: string,
  options: {
    priceMinor?: number
    onHand?: number
    reserved?: number
    status?: 'active' | 'archived'
  }
) {
  made += 1
  const [variant] = await db
    .table('product_variants')
    .insert({
      shop_id: shopId,
      product_id: productId,
      sku: `PT-${made}`,
      price_minor: options.priceMinor ?? 99900,
      is_default: false,
      option_signature: `apparel_size:s${made}`,
      status: options.status ?? 'active',
    })
    .returning('id')
  await db.table('inventory_items').insert({
    variant_id: variant.id,
    shop_id: shopId,
    on_hand: options.onHand ?? 0,
    reserved: options.reserved ?? 0,
  })
  return variant.id as string
}

export const archiveDefault = (productId: string) =>
  db
    .from('product_variants')
    .where({ product_id: productId, is_default: true })
    .update({ status: 'archived' })
