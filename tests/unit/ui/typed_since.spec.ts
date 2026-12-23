import { test } from '@japa/runner'
import { FormApi } from '@tanstack/react-form'
import { restartAfterSave, typedSince } from '#shared/ui/typed_since'
import { type VariantValues, variantValuesAfterSave } from '#shared/ui/product_variants'
import type { SellerProduct } from '#shared/ui/product_details'

/*
 * T-UI-086 (docs/08 §7.1 "One submit in flight"): what is typed while a save is on its way
 * outlives the answer. `typedSince` names the members that changed since the values were sent,
 * and `restartAfterSave` keeps them in the form, tested on the form library itself;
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

test.group('T-UI-086 a form that restarts after a save', () => {
  const coverage = [['all', 'districts']] as const

  // A mounted form whose values are `sent`, with `typed` typed since.
  function formWith<Values extends object>(sent: Values, typed: Partial<Values>) {
    const form = new FormApi({ defaultValues: sent })
    form.mount()
    for (const [name, value] of Object.entries(typed)) {
      form.setFieldValue(name as never, value as never)
    }
    return form
  }

  test('T-UI-086 the form holds the saved record, but for what was typed since', ({ assert }) => {
    const sent = { name: 'Old shop', phone: '', note: 'a' }
    const form = formWith(sent, { note: 'ab' })
    restartAfterSave(form, sent, { name: 'Old shop', phone: '+977', note: 'a' })
    assert.deepEqual(form.state.values, { name: 'Old shop', phone: '+977', note: 'ab' })
    // Still to be saved.
    assert.isFalse(form.state.isDefaultValue)
  })

  test('T-UI-086 members that only mean something together are kept together', ({ assert }) => {
    // "Every district" was saved, and unticked while the save ran.
    const sent = { all: true, districts: ['306', '307'], fee: '100' }
    const saved = { all: true, districts: ['101', '306', '307'], fee: '100.00' }
    const form = formWith(sent, { all: false })
    restartAfterSave(form, sent, saved, coverage)
    assert.deepEqual(form.state.values, { all: false, districts: ['306', '307'], fee: '100.00' })

    const untouched = formWith(sent, {})
    restartAfterSave(untouched, sent, saved, coverage)
    assert.deepEqual(untouched.state.values, saved)
  })
})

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

  test('T-UI-086 an option put back while the save deleted its variant is a new row, not the deleted one', ({
    assert,
  }) => {
    // L was taken out and saved, then ticked again: the form still knew it by its old ID.
    const now = {
      axes: ['size'],
      values: { size: ['s', 'm', 'l'] },
      rows: [...sent.rows, { ...row('l', 'id-deleted', '130'), hasHistory: true, onHand: 4 }],
    }
    const next = variantValuesAfterSave(saved, attributes, sent, now)
    assert.deepEqual(next.rows[2], row('l', null, '130'))
  })

  test('T-UI-086 an option put back while the save archived its variant keeps that variant', ({
    assert,
  }) => {
    const archived = {
      ...variant('id-l', 'l', 13000),
      status: 'archived',
      has_history: true,
      on_hand: 4,
    }
    const now = {
      axes: ['size'],
      values: { size: ['s', 'm', 'l'] },
      rows: [...sent.rows, row('l', 'id-l', '130')],
    }
    const next = variantValuesAfterSave(
      product([...saved.variants, archived] as never),
      attributes,
      sent,
      now
    )
    assert.deepEqual(next.rows[2], {
      ...row('l', 'id-l', '130'),
      archived: true,
      hasHistory: true,
      onHand: 4,
    })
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
