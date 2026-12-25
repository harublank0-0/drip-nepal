import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { test } from '@japa/runner'

/*
 * T-UI-059 (docs/08 §6.2 "Cart" and "Checkout", §6.4; redesign 2, the forms 3):
 * the checkout steps have an order summary, closed above the step below `lg` and
 * on the right from `lg`, with the steps on the left; a panel that takes the
 * page has none; every amount in it is the server's; the cart's and checkout's
 * buttons and the cart line's controls are 44 px high on a phone; shop headings
 * are in the display face. Comments are removed before the source is read.
 */
const components = fileURLToPath(new URL('../../../inertia/components/', import.meta.url))

const read = (path: string) =>
  readFileSync(components + path, 'utf8')
    .replaceAll(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replaceAll(/(?<=^|[\s{(])\/\*[\s\S]*?\*\//gm, '')
    .replaceAll(/^\s*\/\/.*$/gm, '')

test('T-UI-059: the summary sits above the step below lg and beside it from lg', ({ assert }) => {
  const screen = read('checkout/checkout_screen.tsx')
  assert.include(
    screen,
    'const withSummary = !recovery && !placedLookup && !shownPanel && !waiting'
  )
  assert.match(screen, /<MobileOrderSummary [^>]*className="mb-4 lg:hidden"/)
  assert.match(screen, /<DesktopOrderSummary [^>]*className="hidden lg:block"/)
  assert.match(screen, /lg:grid-cols-\[minmax\(0,1fr\)_22rem\]/)
  // The step comes before the box on the right, so the reading order is the visual one.
  assert.isBelow(screen.indexOf('{content}</div>'), screen.indexOf('<DesktopOrderSummary'))

  const summary = read('checkout/order_summary.tsx')
  assert.match(summary, /<details /)
  assert.notMatch(summary, /<details [^>]*\bopen\b/)
})

test('T-UI-059: the summary adds nothing up', ({ assert }) => {
  const summary = read('checkout/order_summary.tsx')
  assert.match(summary, /quote \? quote\.grand_total : cart\.items_subtotal/)
  assert.notMatch(summary, /\.reduce\(|amount_minor\s*[-+*/]|[-+*/]\s*\w+\.amount_minor/)
})

test('T-UI-059: the summary shows no stale quote and prices no line the total leaves out', ({
  assert,
}) => {
  const screen = read('checkout/checkout_screen.tsx')
  assert.include(screen, "quote: step === 'review' ? quote : null,")
  assert.include(screen, "addressPending: step === 'delivery',")

  const summary = read('checkout/order_summary.tsx')
  assert.match(summary, /group\.total === null \|\|/)
  assert.match(summary, /LEFT_OUT = \['out_of_stock', 'unavailable'\]/)
  assert.match(summary, /quantityLocked\(blockingNotices\(cart, line\.id\)\) \? null/)
  assert.include(summary, "t('checkout.page.summary.not_included')")
})

test('T-UI-059: the order buttons and cart controls are 44 px on a phone', ({ assert }) => {
  const review = read('checkout/review_step.tsx')
  assert.include(review, "cn('min-h-11 w-full text-base', PENDING_BUTTON)")
  assert.match(review, /<h3\s+id=\{headingId\}\s+tabIndex=\{-1\}\s+className="font-display /)

  const cart = read('cart/cart_screen.tsx')
  assert.lengthOf(cart.match(/className="mt-4 h-11 w-full text-base"/g) ?? [], 2)
  assert.match(
    cart,
    /className="font-display border-b px-4 py-3 text-lg font-semibold tracking-tight"/
  )

  const line = read('cart/cart_line.tsx')
  assert.match(line, /const TAP = 'min-h-11 lg:min-h-0'/)
  assert.lengthOf(line.match(/className=\{cn\(BLOCKED, TAP\)\}/g) ?? [], 3)
  assert.match(line, /className="[^"]*\bh-11 min-w-16\b[^"]*"/)
})

test('T-UI-059: each item on the checkout page shows its cart photo', ({ assert }) => {
  const thumb = read('checkout/line_thumb.tsx')
  // Decoration beside the title, and a plain plate for a line without a photo.
  assert.match(thumb, /alt: ''/)
  assert.match(thumb, /<MediaPlate\s/)
  // The quote has no photos: a line's is the cart line's with the same id.
  assert.match(thumb, /cartLines\(cart\)\.map\(\(line\) => \[line\.id, line\.image\]\)/)

  const summary = read('checkout/order_summary.tsx')
  assert.match(summary, /image: photos\.get\(line\.cart_item_id\)/)
  assert.match(summary, /<LineThumb image=\{line\.image\} \/>/)

  const review = read('checkout/review_step.tsx')
  assert.match(review, /<LineThumb image=\{photos\.get\(line\.cart_item_id\)\} \/>/)
  assert.match(read('checkout/checkout_screen.tsx'), /photos=\{photosByLine\(cart\)\}/)
})
