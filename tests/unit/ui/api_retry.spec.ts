import { test } from '@japa/runner'
import { createTuyau } from '@tuyau/core/client'
import { API_RETRY } from '#shared/api/retry'

/*
 * T-UI-087 (docs/08 §8.4 rules 2 and 3, docs/06 §5.4): the browser's API client repeats no write
 * by itself, and waits out no 429 or 503 behind the page's back. The client is the page's own
 * library with the page's own setting (`API_RETRY`, inertia/client.ts), over a `fetch` that
 * counts.
 */
const routes = Object.fromEntries(
  ['get', 'put', 'delete', 'post', 'patch'].map((name) => [
    name,
    {
      methods: [name.toUpperCase()],
      pattern: '/thing',
      tokens: [{ old: '/thing', type: 0, val: 'thing', end: '' }],
      types: {},
    },
  ])
)

function clientAnswering(answer: () => Response) {
  const calls: string[] = []
  const client = createTuyau({
    baseUrl: 'http://store.test',
    registry: { routes, $tree: {} },
    retry: API_RETRY,
    fetch: async (input: Request) => {
      calls.push(input.method)
      return answer()
    },
  } as never) as unknown as { request: (name: string, args?: object) => Promise<unknown> }
  return { client, calls }
}

const status =
  (code: number, headers: Record<string, string> = {}) =>
  () =>
    new Response('{}', {
      status: code,
      headers: { 'content-type': 'application/json', ...headers },
    })

test.group('T-UI-087 what the API client sends again', () => {
  test('T-UI-087 {name} goes out once when the answer is {code}')
    .with(
      ['put', 'delete', 'post', 'patch'].flatMap((name) =>
        [429, 500, 503].map((code) => ({ name, code }))
      )
    )
    .run(async ({ assert }, { name, code }) => {
      const { client, calls } = clientAnswering(status(code, { 'retry-after': '1' }))
      await assert.rejects(() => client.request(name, {}))
      assert.deepEqual(calls, [name.toUpperCase()])
    })

  test('T-UI-087 a write whose answer is lost goes out once', async ({ assert }) => {
    const { client, calls } = clientAnswering(() => {
      throw new TypeError('fetch failed')
    })
    await assert.rejects(() => client.request('put', {}))
    assert.lengthOf(calls, 1)
  })

  test('T-UI-087 a read is not repeated on an answer that says how long to wait', async ({
    assert,
  }) => {
    for (const code of [429, 503]) {
      const { client, calls } = clientAnswering(status(code, { 'retry-after': '1' }))
      await assert.rejects(() => client.request('get', {}))
      assert.lengthOf(calls, 1, String(code))
    }
  })

  test('T-UI-087 a read is repeated after a passing server error', async ({ assert }) => {
    let failing = true
    const { client, calls } = clientAnswering(() => {
      const answer = status(failing ? 502 : 200)()
      failing = false
      return answer
    })
    await client.request('get', {})
    assert.lengthOf(calls, 2)
  })
})
