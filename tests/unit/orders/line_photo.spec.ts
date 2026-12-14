import { test } from '@japa/runner'
import { linePhoto } from '#modules/orders/domain/line_photo'

/*
 * T-UI-069: the small photo of a line on the customer's order pages is the one
 * kept with the order, with the sizes of that same photo while the product still
 * has it; an order without one shows the variant's photo now, the first of
 * `photos`; else there is none.
 */
const BASE = 'https://media.example'
const OWN = { '320': 'p/own-320.webp', '640': 'p/own-640.webp' }
const OTHER = { '640': 'p/other-640.webp' }

test.group('T-UI-069 the photo of an order line', () => {
  test('T-UI-069 the kept photo, with its sizes, wherever it now is in the gallery', ({
    assert,
  }) => {
    assert.deepEqual(linePhoto(`${BASE}/p/own-640.webp`, [OTHER, OWN], BASE), {
      src: `${BASE}/p/own-640.webp`,
      srcset: `${BASE}/p/own-320.webp 320w, ${BASE}/p/own-640.webp 640w`,
    })
  })

  test('T-UI-069 the kept photo alone once the product no longer has it', ({ assert }) => {
    assert.deepEqual(linePhoto(`${BASE}/p/gone-640.webp`, [OTHER], BASE), {
      src: `${BASE}/p/gone-640.webp`,
      srcset: '',
    })
  })

  test('T-UI-069 without a kept one, the variant’s photo now', ({ assert }) => {
    assert.deepEqual(linePhoto(null, [OWN, OTHER], BASE), {
      src: `${BASE}/p/own-640.webp`,
      srcset: `${BASE}/p/own-320.webp 320w, ${BASE}/p/own-640.webp 640w`,
    })
  })

  test('T-UI-069 none when there is neither, or no public store', ({ assert }) => {
    assert.isNull(linePhoto(null, [], BASE))
    assert.isNull(linePhoto(null, [OWN], ''))
  })
})
