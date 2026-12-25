import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { world, type World } from '#tests/support/catalog'
import { member, send, signIn } from '#tests/support/courier_http'
import { insertUser, refused, shopValues } from '#tests/support/schema_rows'
import { createOwnerShop, setShopStatus } from '#tests/support/shops'
import { archiveDefault, productOf, variantOf } from '#tests/support/table_products'

/*
 * How few units left a shop calls running low (01 AC-FR-INV-004-1; docs/06 §13.8, proposed; 04a §6.1;
 * vendor workspace part V5).
 *
 * - T-INV-011 `setLowStockThreshold`: 2 until the shop chooses; the number in force decides which
 *   products `low_stock` finds, how many Today counts and what the list says; each change has one
 *   audit row and leaves the shop's version alone, and the number already in force writes nothing;
 *   what is refused, who may, in which shop status, and that another shop's stays as it was
 *   (T-SEC-001, T-SEC-003).
 */
const path = (w: World) => `/api/v1/seller/shops/${w.shop.slug}/inventory/low-stock-threshold`
const set = (w: World, body: unknown) => send(w.owner, 'PUT', path(w), body)
async function statusOf(w: World, body: unknown) {
  const { status } = await set(w, body)
  return status
}
const shopRow = (shopId: string) => db.from('shops').where('id', shopId).firstOrFail()
const audits = (shopId: string) =>
  db.from('audit_logs').where({ action: 'shop.low_stock_update', shop_id: shopId }).orderBy('id')

async function list(w: World, query = '') {
  const response = await send(
    w.owner,
    'GET',
    `/api/v1/seller/shops/${w.shop.slug}/inventory${query}`
  )
  if (response.status !== 200) throw new Error(`listInventory answered ${response.text}`)
  return response.body as {
    data: { title: string }[]
    meta: { total: number; low_stock_threshold: number }
  }
}

// One product on sale for each number, with that many units left of its only size.
async function stocked(w: World, units: number[]) {
  for (const onHand of units) {
    const id = await productOf(w.shop.shopId, `Product with ${onHand}`, { status: 'published' })
    await archiveDefault(id)
    await variantOf(w.shop.shopId, id, { onHand })
  }
}

test.group('T-INV-011 the number in force', () => {
  test('T-INV-011 it is 2 until the shop chooses, and the row takes 0 to 1,000', async ({
    assert,
  }) => {
    const [row] = await db
      .table('shops')
      .insert(shopValues(await insertUser()))
      .returning(['id', 'low_stock_threshold'])
    assert.equal(row.low_stock_threshold, 2)
    for (const units of [-1, 1001]) {
      await refused(
        assert,
        (trx) => trx.from('shops').where('id', row.id).update({ low_stock_threshold: units }),
        { code: '23514', constraint: 'shops_low_stock_threshold_check' },
        String(units)
      )
    }
    for (const units of [0, 1000]) {
      await db.from('shops').where('id', row.id).update({ low_stock_threshold: units })
    }
  })

  test('T-INV-011 the filter and the list follow it, a sold-out size included', async ({
    assert,
  }) => {
    const w = await world()
    await stocked(w, [0, 1, 2, 3, 5, 6])
    const low = async () => {
      const { data, meta } = await list(w, '?low_stock=true&sort=title_asc')
      assert.equal(meta.total, data.length)
      return { titles: data.map((row) => row.title), said: meta.low_stock_threshold }
    }
    const with0to2 = ['Product with 0', 'Product with 1', 'Product with 2']
    assert.deepEqual(await low(), { titles: with0to2, said: 2 })

    const more = await set(w, { units: 5 })
    assert.equal(more.status, 200, more.text)
    assert.deepEqual(more.body, { data: { units: 5 } })
    assert.deepEqual(await low(), {
      titles: [...with0to2, 'Product with 3', 'Product with 5'],
      said: 5,
    })

    await set(w, { units: 0 })
    assert.deepEqual(await low(), { titles: ['Product with 0'], said: 0 })
    // The list itself is never narrowed by it, and neither is "Out of stock".
    const whole = await list(w)
    assert.equal(whole.meta.total, 6)
    const soldOut = await list(w, '?out_of_stock=true')
    assert.equal(soldOut.meta.total, 1)
  })
})

test.group('T-INV-011 setLowStockThreshold', () => {
  test('T-INV-011 a change has one audit row and leaves the version; the same number writes nothing', async ({
    assert,
  }) => {
    const w = await world()
    const before = await shopRow(w.shop.shopId)
    assert.equal(await statusOf(w, { units: 2 }), 200)
    assert.lengthOf(await audits(w.shop.shopId), 0)
    assert.equal(await statusOf(w, { units: 4 }), 200)
    assert.equal(await statusOf(w, { units: 4 }), 200)
    const after = await shopRow(w.shop.shopId)
    assert.equal(after.low_stock_threshold, 4)
    // The profile's form holds that version, and a stock setting must not refuse its save.
    assert.equal(after.version, before.version)
    const [audit, ...others] = await audits(w.shop.shopId)
    assert.lengthOf(others, 0)
    assert.deepEqual(audit.changes, { low_stock_threshold: { from: 2, to: 4 } })
    assert.equal(audit.actor_user_id, w.shop.ownerId)
    assert.equal(audit.subject_id, w.shop.shopId)
  })

  test('T-INV-011 {label} is refused [T-SEC-003]')
    .with([
      { label: 'no number', body: {}, field: 'units', code: 'required' },
      { label: 'fewer than none', body: { units: -1 }, field: 'units', code: 'range' },
      { label: 'more than 1,000', body: { units: 1001 }, field: 'units', code: 'range' },
      { label: 'half a unit', body: { units: 1.5 }, field: 'units', code: 'without_decimals' },
      { label: 'a number as text', body: { units: '3' }, field: 'units', code: 'number' },
      {
        label: 'another shop named in the body',
        body: { units: 3, shop_id: 'x' },
        field: 'shop_id',
        code: 'unknown_field',
      },
    ])
    .run(async ({ assert }, { body, field, code }) => {
      const w = await world()
      const response = await set(w, body)
      assert.equal(response.status, 422, response.text)
      assert.deepInclude(response.body.errors[0], { field, code })
      const row = await shopRow(w.shop.shopId)
      assert.equal(row.low_stock_threshold, 2)
    })

  test('T-INV-011 a role that may not change stock, and a shop that may not change its catalogue, are refused', async ({
    assert,
  }) => {
    const w = await world()
    const viewer = await signIn(await member(w.shop.shopId, 'viewer'))
    const byViewer = await send(viewer, 'PUT', path(w), { units: 7 })
    assert.equal(byViewer.status, 403, byViewer.text)
    const editor = await signIn(await member(w.shop.shopId, 'catalog_editor'))
    const byEditor = await send(editor, 'PUT', path(w), { units: 7 })
    assert.equal(byEditor.status, 200, byEditor.text)
    await setShopStatus(w.shop.shopId, 'suspended')
    const suspended = await set(w, { units: 9 })
    assert.equal(suspended.status, 403, suspended.text)
    assert.equal(suspended.body.code, 'SHOP_NOT_ACTIVE')
    const row = await shopRow(w.shop.shopId)
    assert.equal(row.low_stock_threshold, 7)
  })

  test('T-INV-011 another shop is a 404 and keeps its own number [T-SEC-001]', async ({
    assert,
  }) => {
    const w = await world()
    const other = await createOwnerShop()
    const refusedThere = await send(
      w.owner,
      'PUT',
      `/api/v1/seller/shops/${other.slug}/inventory/low-stock-threshold`,
      { units: 9 }
    )
    assert.equal(refusedThere.status, 404)
    assert.equal(await statusOf(w, { units: 9 }), 200)
    const theirs = await shopRow(other.shopId)
    assert.equal(theirs.low_stock_threshold, 2)
  })
})
