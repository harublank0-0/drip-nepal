import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { test } from '@japa/runner'

/*
 * T-UI-060 (docs/08 §6.2 "Cart" and "Checkout"; redesign 2, the forms 3b): the
 * cart's and checkout's phone bottom bar stands in for the one button marked
 * `data-primary-action`, only while that button is out of view and only below
 * `lg`. It presses that button and makes no call of its own, so the page's
 * checks and its one-at-a-time guard apply; a press on a disabled button brings
 * it into view instead. Comments are removed before the source is read.
 */
const inertia = fileURLToPath(new URL('../../../inertia/', import.meta.url))

const read = (path: string) =>
  readFileSync(inertia + path, 'utf8')
    .replaceAll(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replaceAll(/(?<=^|[\s{(])\/\*[\s\S]*?\*\//gm, '')
    .replaceAll(/^\s*\/\/.*$/gm, '')

const marks = (path: string) => read(path).match(/\bdata-primary-action\b(?!\])/g)?.length ?? 0

test('T-UI-060: each step and the cart mark one primary button', ({ assert }) => {
  // The cart draws one of two: a link, or a button that opens the review dialog.
  assert.equal(marks('components/cart/cart_screen.tsx'), 2)
  assert.equal(marks('components/checkout/delivery_step.tsx'), 1)
  assert.equal(marks('components/checkout/guest_details_form.tsx'), 1)
  assert.equal(marks('components/checkout/review_step.tsx'), 1)
})

test('T-UI-060: the bar shows only out of view, below lg, and only presses the button', ({
  assert,
}) => {
  const bar = read('components/common/action_bar.tsx')
  assert.include(bar, "root.querySelector<HTMLElement>('[data-primary-action]')")
  assert.include(bar, 'const shown = mirrored !== null && inView === false')
  assert.include(bar, 'if (!shown) return null')
  assert.match(bar, /data-action-bar\s+className="[^"]*\bfixed\b[^"]*\blg:hidden\b[^"]*"/)
  // One press of the page's button, and only after a disabled one has been turned back.
  assert.lengthOf(bar.match(/\.click\(\)/g) ?? [], 1)
  const disabled = bar.indexOf('if (mirrored?.disabled)')
  assert.isAbove(disabled, 0)
  assert.isAbove(bar.indexOf('button.click()'), disabled)
  assert.match(
    bar,
    /button\.scrollIntoView[\s\S]*button\.focus[\s\S]*return[\s\S]*button\.click\(\)/
  )
  assert.notMatch(bar, /client\.|fetch\(|router\./)
  // Focus on the bar moves to the page's button as it comes into view, and a queued
  // record of another button is ignored.
  assert.include(bar, 'entries.filter((one) => one.target === target.current).pop()')
  assert.include(bar, 'bar.current?.contains(document.activeElement)')

  // The page leaves room for it at every width it shows.
  assert.include(read('layouts/storefront_layout.tsx'), 'className="h-bottom-bar lg:hidden"')
  for (const screen of ['cart/cart_screen.tsx', 'checkout/checkout_screen.tsx'])
    assert.match(read(`components/${screen}`), /<ActionBar\s+scope=\{scope\}/)
})
