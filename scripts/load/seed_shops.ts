import db from '@adonisjs/lucid/services/db'
import { autoComplete } from '#modules/orders/jobs/auto_complete'
import { categoryId, create, draftBody, productPath, type World } from '#tests/support/catalog'
import { addLine, call, guestPlaceBody, PLACE, QUOTE, visitor } from '#tests/support/checkout'
import { key, send, signIn } from '#tests/support/courier_http'
import { createOwnerShop } from '#tests/support/shops'
import { act, configureShipping, readyAsset } from '#tests/support/storefront_products'

/*
 * What the app itself makes for the load test's seed (T-PERF-001): a shop, its products and one
 * completed order, each through the API a seller and a guest use. sql/clone_products.sql and
 * sql/clone_orders.sql copy their rows. A step that is refused stops the seed.
 */

export type MadeProduct = { id: string; variantIds: string[] }

type Shape = {
  category: string
  audience: string[]
  material: string
  title: string
  price: number
}

// Eight kinds of clothes, all with a size and a colour, so six variants each: 30,000 for 5,000.
export const SHAPES: readonly Shape[] = [
  {
    category: 't-shirts',
    audience: ['men', 'women'],
    material: 'cotton',
    title: 'Everyday crew tee',
    price: 129_900,
  },
  {
    category: 'shirts',
    audience: ['men'],
    material: 'linen',
    title: 'Linen shirt',
    price: 249_900,
  },
  {
    category: 'hoodies-sweatshirts',
    audience: ['men', 'women'],
    material: 'cotton',
    title: 'Heavy hoodie',
    price: 329_900,
  },
  {
    category: 'joggers',
    audience: ['men'],
    material: 'polyester',
    title: 'Track joggers',
    price: 219_900,
  },
  {
    category: 'jackets',
    audience: ['men'],
    material: 'polyester',
    title: 'Monsoon jacket',
    price: 549_900,
  },
  {
    category: 'kurtas',
    audience: ['women'],
    material: 'cotton',
    title: 'Block print kurta',
    price: 279_900,
  },
  {
    category: 'dresses-jumpsuits',
    audience: ['women'],
    material: 'viscose',
    title: 'Summer dress',
    price: 299_900,
  },
  {
    category: 'tops-blouses',
    audience: ['women'],
    material: 'silk',
    title: 'Silk top',
    price: 189_900,
  },
]

const SIZES = ['s', 'm', 'l']
const COLORS = [
  ['black', 'white'],
  ['navy', 'grey'],
  ['olive', 'black'],
]
const PHOTO_WIDTHS = [640, 1024]

type Answer = { status: number; text: string }

function must(what: string, answer: Answer, ...statuses: number[]) {
  if (!statuses.includes(answer.status)) {
    throw new Error(`T-PERF-001 seed: ${what} answered ${answer.status}: ${answer.text}`)
  }
}

export async function makeShop(slug: string, name: string): Promise<World> {
  const shop = await createOwnerShop({ slug, name })
  const w = { shop, owner: await signIn(shop.ownerId) }
  await configureShipping(w)
  return w
}

/*
 * A published product of six variants with two photos. `stock` gives the units of each variant by
 * its place; they come in through `adjustInventory`, which writes the journal's row, and never by
 * an update of `inventory_items`, so the stock and its journal agree (docs/05 §5.10).
 */
export async function makeProduct(
  w: World,
  shape: Shape,
  place: number,
  stock: (place: number) => number
): Promise<MadeProduct> {
  const created = await create(
    w,
    await draftBody({
      title: shape.title,
      description: `${shape.title}: made in Nepal, for everyday wear. Wash it cold, dry it in shade.`,
      category_id: await categoryId(shape.category),
      attributes: [
        { attribute_code: 'audience', value_codes: shape.audience },
        { attribute_code: 'material', value_codes: [shape.material] },
      ],
      warranty_text: 'No warranty',
    })
  )
  must('createProduct', created, 201)
  const id = created.body.data.id as string
  const path = productPath(w.shop.slug, id)

  const variants = COLORS[place % COLORS.length].flatMap((color) =>
    SIZES.map((size) => ({
      option_value_codes: { color, apparel_size: size },
      sku: `LOAD-${place}-${color.toUpperCase()}-${size.toUpperCase()}`,
      price_minor: size === 'l' ? shape.price + 10_000 : shape.price,
    }))
  )
  const replaced = await send(
    w.owner,
    'PUT',
    `${path}/variants`,
    { option_axes: ['apparel_size', 'color'], variants },
    { 'If-Match': '"1"' }
  )
  must('replaceProductVariants', replaced, 200)

  const rows = await db
    .from('product_variants')
    .where({ product_id: id, status: 'active' })
    .select('id', 'sku')
  const bySku = new Map(rows.map((row) => [row.sku as string, row.id as string]))
  const variantIds = variants.map((variant) => bySku.get(variant.sku)!)
  for (const [at, variantId] of variantIds.entries()) {
    const received = await send(
      w.owner,
      'POST',
      `/api/v1/seller/shops/${w.shop.slug}/inventory/${variantId}/adjustments`,
      { delta: stock(at), reason_code: 'received_stock', note: null },
      { 'Idempotency-Key': key() }
    )
    must('adjustInventory', received, 200, 201)
  }

  const items = []
  for (const [at, width] of PHOTO_WIDTHS.entries()) {
    items.push({
      media_asset_id: await readyAsset(w.shop.shopId, w.shop.ownerId, width),
      position: at + 1,
      alt_text: `${shape.title}, photo ${at + 1}`,
    })
  }
  must(
    'replaceProductMedia',
    await send(w.owner, 'PUT', `${path}/media`, { items }, { 'If-Match': '"2"' }),
    200
  )
  must('publishProduct', await act(w, id, 'publish'), 200)
  return { id, variantIds }
}

/*
 * A guest's order of one unit, taken by the seller's own steps to `delivered` with its cash
 * collected, then completed by the app's `orders.auto_complete` once its return window is moved
 * into the past, which is the one thing a seed cannot wait for. `phone` is the guest's own.
 */
export async function makeCompletedOrder(
  w: World,
  variantId: string,
  phone: string
): Promise<string> {
  const client = await visitor()
  await addLine(client, variantId, 1)
  const guest = { name: 'Load guest', phone, email: 'load-past-order@example.com' }
  const { address } = guestPlaceBody(0, 0)
  const quote = await call(client, 'POST', QUOTE, { guest, address, payment_method: 'cod' })
  must('quoteCheckout', quote, 200)
  const placed = await call(
    client,
    'POST',
    PLACE,
    guestPlaceBody(quote.body.data.grand_total.amount_minor, quote.body.data.cart_version, {
      guest: { ...guest, age_confirmed: true },
    }),
    { 'Idempotency-Key': key() }
  )
  must('placeOrder', placed, 201)
  const number = placed.body.data.number as string
  const base = `/api/v1/seller/shops/${w.shop.slug}/orders/${number}-1`
  const step = async (path: string, body: Record<string, unknown>) =>
    must(
      path,
      await send(w.owner, 'POST', `${base}/${path}`, body, { 'Idempotency-Key': key() }),
      200
    )

  await step('accept', {})
  // A guest's order is confirmed by a call before it is shipped (docs/05 §6.3).
  await step('phone-confirmation', {})
  await step('fulfillment-events', { event: 'packed' })
  await step('fulfillment-events', { event: 'shipped', courier_name: 'Load courier' })
  await step('fulfillment-events', { event: 'delivered' })
  const order = await db.from('orders').where('number', number).firstOrFail()
  await step('cod-collection', {
    outcome: 'collected',
    amount_minor: Number(order.grand_total_minor),
  })
  await db.rawQuery(
    `UPDATE shipments
        SET shipped_at = now() - interval '9 days', delivered_at = now() - interval '8 days',
            return_window_ends_at = now() - interval '1 day'
      WHERE shop_order_id IN (SELECT id FROM shop_orders WHERE order_id = ?)`,
    [order.id]
  )
  await autoComplete(null)
  const done = await db.from('orders').where('id', order.id).firstOrFail()
  if (done.status !== 'completed') {
    throw new Error(`T-PERF-001 seed: the past order is ${done.status}, not completed`)
  }
  return order.id as string
}
