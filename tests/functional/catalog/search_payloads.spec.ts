import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { create, draftBody, productsPath, world, type World } from '#tests/support/catalog'
import { send } from '#tests/support/courier_http'
import { useJobBoss } from '#tests/support/jobs'

/*
 * T-SEC-015 (docs/07 TM-12): what a visitor or a seller types into a search, a filter or a sort is
 * data. In the seller's lists `%`, `_` and `\` are the characters themselves, not wildcards; a
 * status, cursor or sort that is not one of the documented values is refused before a query; and no
 * payload makes a query fail or changes a row.
 */
const PAYLOADS = [
  `' OR '1'='1`,
  `'; DROP TABLE products; --`,
  `") OR 1=1 --`,
  `a' UNION SELECT password_hash FROM users --`,
  '%',
  '_',
  '\\',
  `\\'`,
  '$1',
  '?',
  ':q',
  'tee & !shirt | (',
  `"unbalanced`,
  '<script>alert(1)</script>',
]

const query = (path: string, values: Record<string, string>) =>
  `${path}?${new URLSearchParams(values).toString()}`

test.group('T-SEC-015 search, sort and filter payloads', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })
  group.each.timeout(30_000)

  const titles = (body: { data: { title: string }[] }) => body.data.map((item) => item.title).sort()

  async function shopWith(w: World, names: string[]) {
    for (const title of names) {
      const made = await create(w, await draftBody({ title }))
      if (made.status !== 201) throw new Error(made.text)
    }
  }

  test('T-SEC-015 in the seller’s lists a wildcard character finds only itself', async ({
    assert,
  }) => {
    const w = await world()
    await shopWith(w, ['100% cotton tee', '100 cotton tee', 'A_line kurta', 'Aline kurta', 'C\\D'])
    const lists = [productsPath(w.shop.slug), `/api/v1/seller/shops/${w.shop.slug}/inventory`]
    for (const path of lists) {
      for (const [q, found] of [
        ['100%', ['100% cotton tee']],
        ['100', ['100 cotton tee', '100% cotton tee']],
        ['A_', ['A_line kurta']],
        ['C\\', ['C\\D']],
        ['%', []],
        ['_', []],
        ['\\', []],
      ] as const) {
        const answer = await send(w.owner, 'GET', query(path, { q }))
        assert.equal(answer.status, 200, `${path} ${q}`)
        assert.deepEqual(titles(answer.body), [...found], `${path} ${q}`)
      }
    }
  })

  test('T-SEC-015 no payload fails a query, finds what it does not match, or passes as a filter', async ({
    assert,
  }) => {
    const w = await world()
    await shopWith(w, ['Organic cotton crew tee'])
    const seller = productsPath(w.shop.slug)
    const rows = async () => {
      const [products, users] = await Promise.all([
        db.from('products').count('* as n').first(),
        db.from('users').count('* as n').first(),
      ])
      return [products.n, users.n]
    }
    const before = await rows()
    for (const payload of PAYLOADS) {
      const listed = await send(w.owner, 'GET', query(seller, { q: payload }))
      assert.equal(listed.status, 200, payload)
      assert.lengthOf(listed.body.data, 0, payload)

      for (const [path, parameter] of [
        [seller, 'status'],
        [seller, 'cursor'],
        [`/api/v1/seller/shops/${w.shop.slug}/orders`, 'status'],
        ['/api/v1/catalog/products', 'sort'],
      ]) {
        const refused = await send(w.owner, 'GET', query(path, { [parameter]: payload }))
        assert.equal(refused.status, 400, `${path} ${parameter}=${payload}: ${refused.text}`)
      }

      const searched = await send(w.owner, 'GET', query('/api/v1/catalog/products', { q: payload }))
      assert.oneOf(searched.status, [200, 400], payload)
      const page = await w.owner.request(query('/search', { q: payload }), {
        headers: { Accept: 'text/html' },
      })
      const html = await page.text()
      assert.isBelow(page.status, 500, payload)
      assert.notInclude(html, '<script>alert(1)</script>', 'the term is escaped in the page')
    }
    assert.deepEqual(await rows(), before)
  })
})
