import { test } from '@japa/runner'
import { readFile } from 'node:fs/promises'
import app from '@adonisjs/core/services/app'
import { PLATFORM_PERMISSIONS } from '#modules/identity/staff'
import { SHOP_PERMISSIONS } from '#modules/shops/permissions'

/*
 * T-SEC-032 (docs/adr/0006; docs/10 §6): the permission maps in the code are the tables of docs/07
 * §4.2 and §4.3, which own them. The shop map is the whole table. The platform map holds the
 * permissions of the operations that are built, so it may lack a row, never differ from one.
 */
async function table(heading: string, roles: Record<string, string>) {
  const text = await readFile(
    app.makePath('docs/07-security-threat-model-and-permissions.md'),
    'utf8'
  )
  const start = text.indexOf(`### ${heading}`)
  const lines = text
    .slice(start, text.indexOf('\n### ', start + 1))
    .split('\n')
    .filter((line) => line.startsWith('|'))
    .map((line) =>
      line
        .slice(1, -1)
        .split('|')
        .map((cell) => cell.trim())
    )
  const columns = lines[0]
    .slice(1)
    .map((cell) => cell.replaceAll('`', ''))
    .map((cell) => roles[cell] ?? cell)
  const map: Record<string, string[]> = {}
  for (const [name, ...cells] of lines.slice(2)) {
    const slug = /^`([a-z._]+)`/.exec(name)?.[1]
    if (slug) map[slug] = columns.filter((_, index) => cells[index] === '✓')
  }
  return map
}

const mutable = (map: Record<string, readonly string[]>) =>
  Object.fromEntries(Object.entries(map).map(([slug, roles]) => [slug, [...roles]]))

test.group('T-SEC-032 the permission maps are the tables of docs/07', () => {
  test('T-SEC-032 the shop map is the table of 07 §4.3', async ({ assert }) => {
    const documented = await table('4.3 Shop roles and permissions', { Owner: 'owner' })
    assert.isAbove(Object.keys(documented).length, 10)
    assert.deepEqual(mutable(SHOP_PERMISSIONS), documented)
  })

  test('T-SEC-032 each platform permission in the code is its row of 07 §4.2', async ({
    assert,
  }) => {
    const documented = await table('4.2 Platform roles and permissions', {})
    assert.isAbove(Object.keys(documented).length, 15)
    for (const [slug, roles] of Object.entries(PLATFORM_PERMISSIONS)) {
      assert.deepEqual([...roles], documented[slug], slug)
    }
  })
})
