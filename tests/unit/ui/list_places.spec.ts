import { readFileSync } from 'node:fs'
import { test } from '@japa/runner'
import { createListPlaces } from '#shared/ui/list_places'

/*
 * T-UI-104 (docs/08 §4.3 `BackToList`, §7.2; docs/12 §9, workspace part V3a): the way back from a
 * row's page to its list. The rules on their own; the press itself is checked in a browser.
 */
const ORDERS = '/seller/demo/orders'
const PRODUCTS = '/seller/demo/products'
const DELIVERY = '/seller/demo/delivery'

const read = (path: string) =>
  readFileSync(new URL(`../../../inertia/${path}`, import.meta.url), 'utf8').replaceAll(/\s+/g, ' ')

test.group('T-UI-104 the way back to a list', () => {
  test('T-UI-104 from the open list, Back leads there, as it was left', ({ assert }) => {
    const places = createListPlaces()
    places.visitStarts()
    places.shows(ORDERS, `${ORDERS}?status=accepted`)
    places.shows(ORDERS, `${ORDERS}?status=accepted&q=zt7k`)
    places.visitStarts()
    // The row's page renders while the list is still there, then the list goes.
    assert.deepEqual(places.wayBack(ORDERS), {
      address: `${ORDERS}?status=accepted&q=zt7k`,
      isStepBack: true,
    })
    places.leaves(ORDERS)
    // Opened again from elsewhere: the same rows, by a visit.
    assert.deepEqual(places.wayBack(ORDERS), {
      address: `${ORDERS}?status=accepted&q=zt7k`,
      isStepBack: false,
    })
  })

  test('T-UI-104 a page reached another way gets the address alone', ({ assert }) => {
    const places = createListPlaces()
    assert.deepEqual(places.wayBack(ORDERS), { address: ORDERS, isStepBack: false })
    // From another list.
    places.shows(PRODUCTS, `${PRODUCTS}?q=tee`)
    assert.deepEqual(places.wayBack(ORDERS), { address: ORDERS, isStepBack: false })
    // By Back or Forward from the list itself: what lies before the page is not that list.
    places.shows(ORDERS, `${ORDERS}?late=true`)
    places.historyStep()
    assert.deepEqual(places.wayBack(ORDERS), { address: `${ORDERS}?late=true`, isStepBack: false })
    places.visitStarts()
    assert.isTrue(places.wayBack(ORDERS).isStepBack)
  })

  test('T-UI-104 a page two lists open goes back to the one shown last', ({ assert }) => {
    const places = createListPlaces()
    const lists = [ORDERS, DELIVERY] as const
    // Opened from neither: the first.
    assert.equal(places.latestOf(lists), ORDERS)
    places.shows(DELIVERY, `${DELIVERY}?step=on_the_way`)
    assert.equal(places.latestOf(lists), DELIVERY)
    places.shows(ORDERS, ORDERS)
    places.shows(PRODUCTS, PRODUCTS)
    assert.equal(places.latestOf(lists), ORDERS)
    // Shown again, with other filters.
    places.shows(DELIVERY, `${DELIVERY}?step=to_pack`)
    assert.equal(places.latestOf(lists), DELIVERY)
    assert.equal(places.wayBack(DELIVERY).address, `${DELIVERY}?step=to_pack`)
  })

  test('T-UI-104 a list reached by Back reads its rows again once it stands at its old place', ({
    assert,
  }) => {
    const places = createListPlaces()
    const done: string[] = []
    // Reached by a visit: nothing to read again.
    places.visitStarts()
    places.afterStep(() => done.push('visit'))
    places.landed()
    assert.deepEqual(done, [])

    // Back: the list shows before its place is restored, and waits for that.
    places.historyStep()
    places.afterStep(() => done.push('waited'))
    assert.deepEqual(done, [])
    places.landed()
    assert.deepEqual(done, ['waited'])
    // Once only.
    places.landed()
    assert.deepEqual(done, ['waited'])

    // Back, and the place is restored before the list is ready to ask.
    places.historyStep()
    places.landed()
    places.afterStep(() => done.push('at once'))
    assert.deepEqual(done, ['waited', 'at once'])

    // The list goes before its place is restored.
    places.historyStep()
    places.afterStep(() => done.push('gone'))()
    places.landed()
    assert.deepEqual(done, ['waited', 'at once'])
  })

  test('T-UI-104 the page tells the lists when it stands at its place', ({ assert }) => {
    const hook = read('hooks/use_table_visits.ts')
    assert.include(hook, 'const offStep = listPlaces.afterStep(() => made.ask())')
    assert.include(hook, 'return () => { offStep()')
    // A frame after `navigate`, which follows the frame that Inertia restores the place in.
    assert.include(
      read('lib/list_places.ts'),
      "router.on('navigate', () => window.requestAnimationFrame(() => listPlaces.landed()))"
    )
    // A document that Back loaded again shows its old rows too.
    assert.include(
      read('lib/list_places.ts'),
      "if (loaded?.type === 'back_forward') listPlaces.historyStep()"
    )
  })

  test('T-UI-104 every page of a row has this way back', ({ assert }) => {
    for (const [file, path] of [
      ['pages/seller/product_edit.tsx', 'seller.products'],
      ['pages/seller/product_new.tsx', 'seller.products'],
      ['pages/seller/stock_history.tsx', 'seller.inventory'],
    ]) {
      assert.include(read(file), `<BackToList path={urlFor('${path}', `, file)
    }
    // An order is opened from two lists.
    const order = read('components/seller/shop_order_view.tsx')
    assert.include(order, 'listPlaces.latestOf([orders, delivery])')
    assert.include(order, '<BackToList path={path}>')
    const link = read('components/seller/data_table/back_to_list.tsx')
    // A press for a new tab keeps the link's address.
    assert.include(link, 'if (!isStepBack || !plain || event.altKey) return')
    assert.include(link, 'event.preventDefault() window.history.back()')
  })
})
