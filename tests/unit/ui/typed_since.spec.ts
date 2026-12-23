import { test } from '@japa/runner'
import { typedSince } from '#shared/ui/typed_since'
import { type VariantValues, variantValuesAfterSave } from '#shared/ui/product_variants'
import type { SellerProduct } from '#shared/ui/product_details'

/*
 * T-UI-086 (docs/08 §7.1 "One submit in flight"): what is typed while a save is on its way
 * outlives the answer. `typedSince` names the members that changed since the values were sent;
 * the variants editor, whose one member holds every row, keeps the typed rows with the IDs the
 * save gave them (`variantValuesAfterSave`), so the next save changes those variants and creates
 * none twice.
 */
test.group('T-UI-086 what is typed during a save', () => {
  const sent = { title: 'Kurta', tags: ['a', 'b'], sizes: { s: ['1'] } }

  test('T-UI-086 nothing typed names nothing, though the values are other objects', ({
    assert,
  }) => {
    assert.deepEqual(typedSince(sent, structuredClone(sent)), [])
  })

  test('T-UI-086 a changed text, list and nested value are named, the rest is not', ({
    assert,
  }) => {
    assert.deepEqual(typedSince(sent, { ...sent, title: 'Kurta set' }), ['title'])
    assert.deepEqual(typedSince(sent, { ...sent, tags: ['a'] }), ['tags'])
    assert.deepEqual(typedSince(sent, { ...sent, sizes: { s: ['1', '2'] } }), ['sizes'])
  })
})

const variant = (id: string, code: string, price: number) => ({
  id,
  sku: `DN-${code.toUpperCase()}`,
  status: 'active',
  is_default: false,
  has_history: false,
  on_hand: 0,
  option_value_codes: { size: code },
  price: { amount_minor: price, currency: 'NPR' },
  compare_at_price: null,
  weight_grams: null,
})

const product = (variants: ReturnType<typeof variant>[]) =>
  ({ public_id: 'ABC', option_axes: ['size'], variants }) as unknown as SellerProduct

const attributes = [
  {
    code: 'size',
    name: 'Size',
    values: ['s', 'm', 'l'].map((code) => ({ code, name: code, is_active: true })),
  },
] as never

const row = (code: string, id: string | null, price: string) => ({
  key: `size:${code}`,
  codes: { size: code },
  id,
  archived: false,
  hasHistory: false,
  onHand: 0,
  sku: `DN-${code.toUpperCase()}`,
  price,
  compareAt: '',
  weight: '',
})

test.group('T-UI-086 the variants typed in during a save', () => {
  const sent: VariantValues = {
    axes: ['size'],
    values: { size: ['s', 'm'] },
    rows: [row('s', 'id-s', '100'), row('m', null, '100')],
  }
  const saved = product([variant('id-s', 's', 10000), variant('id-m', 'm', 10000)])

  test('T-UI-086 with nothing typed the editor holds the saved variants', ({ assert }) => {
    const next = variantValuesAfterSave(saved, attributes, sent, structuredClone(sent))
    assert.deepEqual(
      next.rows.map(({ id, price }) => [id, price]),
      [
        ['id-s', '100'],
        ['id-m', '100'],
      ]
    )
  })

  test('T-UI-086 a price typed meanwhile stays, on the variant the save created', ({ assert }) => {
    const now = { ...sent, rows: [sent.rows[0], row('m', null, '120')] }
    const next = variantValuesAfterSave(saved, attributes, sent, now)
    assert.deepEqual(
      next.rows.map(({ id, price }) => [id, price]),
      [
        ['id-s', '100'],
        ['id-m', '120'],
      ]
    )
  })

  test('T-UI-086 a size added meanwhile stays as a new row', ({ assert }) => {
    const now = {
      axes: ['size'],
      values: { size: ['s', 'm', 'l'] },
      rows: [...sent.rows, row('l', null, '100')],
    }
    const next = variantValuesAfterSave(saved, attributes, sent, now)
    assert.deepEqual(
      next.rows.map(({ id, key }) => [id, key]),
      [
        ['id-s', 'size:s'],
        ['id-m', 'size:m'],
        [null, 'size:l'],
      ]
    )
    assert.deepEqual(next.values, now.values)
  })
})
