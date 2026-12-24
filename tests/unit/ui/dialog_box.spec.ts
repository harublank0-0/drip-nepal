import { readFileSync } from 'node:fs'
import { test } from '@japa/runner'

/*
 * T-UI-007, the box of a dialog (docs/08 §7.3 rule 7), read in the sources of
 * the two primitives every dialog stands on: it is never taller than the
 * window, scrolls inside, and its one column is as wide as the box, so a long
 * reason or one long word cannot push the buttons out of reach.
 */
const PRIMITIVES = ['alert-dialog', 'dialog']

test.group('T-UI-007 the box of a dialog', () => {
  test('T-UI-007 {$self} fits the window and scrolls inside')
    .with(PRIMITIVES)
    .run(({ assert }, name) => {
      const source = readFileSync(
        new URL(`../../../inertia/components/ui/${name}.tsx`, import.meta.url),
        'utf8'
      )
      const box = source.match(/'([^']*\bfixed top-1\/2 left-1\/2[^']*)'/)?.[1].split(' ') ?? []
      assert.includeMembers(box, ['max-h-[calc(100dvh-2rem)]', 'overflow-y-auto', 'grid-cols-1'])
    })
})
