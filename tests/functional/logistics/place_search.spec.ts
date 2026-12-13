import { test } from '@japa/runner'
import { forgetPlaceSearches } from '#modules/logistics/actions/search_places'
import { swapPlaceSearch, type Place } from '#modules/logistics/providers/place_search'
import { clientNetwork } from '#modules/platform/rate_limits'
import { forgetKeys, guest, postJson, type Guest } from '#tests/support/identity'

/*
 * T-IAM-115 (docs/06 §13.2 `searchPlaces`; 01 AC-FR-IAM-012-8): places by
 * name, from a faked search service.
 */
const SEARCH = '/api/v1/locations/place-search'
const MALL = { name: 'Civil Mall', context: 'Sundhara', latitude: 27.6992, longitude: 85.3123 }

test.group('T-IAM-115 searchPlaces', (group) => {
  let asked: string[] = []
  let answer: Place[] | null = null
  const networks: string[] = []
  const freeService = () => forgetKeys('place_search_out', 'site')

  async function visitor() {
    const client = await guest()
    networks.push(clientNetwork(client.ip))
    return client
  }
  const search = (client: Guest, body: unknown) => postJson(client, SEARCH, body)

  group.each.setup(async () => {
    asked = []
    answer = [MALL]
    forgetPlaceSearches()
    await freeService()
    const restore = swapPlaceSearch({
      async search(query) {
        asked.push(query)
        return answer
      },
    })
    return async () => {
      restore()
      await freeService()
      for (const network of networks.splice(0)) await forgetKeys('place_search_ip', network)
    }
  })

  test('T-IAM-115 it answers the places, asking once for the same words', async ({ assert }) => {
    const client = await visitor()
    const first = await search(client, { words: '  Civil Ma ' })
    assert.equal(first.status, 200, first.text)
    assert.deepEqual(first.body, { data: [MALL] })
    const again = await search(client, { words: 'civil ma' })
    assert.deepEqual(again.body, { data: [MALL] })
    assert.deepEqual(asked, ['Civil Ma'])
  })

  test('T-IAM-115 a failing or busy service answers no places', async ({ assert }) => {
    const client = await visitor()
    answer = null
    const failed = await search(client, { words: 'thamel' })
    assert.equal(failed.status, 200, failed.text)
    assert.deepEqual(failed.body, { data: [] })
    // Two a second go out; a third new search within it is not sent.
    answer = [MALL]
    await search(client, { words: 'baneshwor' })
    const busy = await search(client, { words: 'kalanki' })
    assert.deepEqual(busy.body, { data: [] })
    assert.lengthOf(asked, 2)
  })

  test('T-IAM-115 too short, too long or another member is 422 and asks nothing', async ({
    assert,
  }) => {
    const client = await visitor()
    for (const body of [
      { words: 'th' },
      { words: 'x'.repeat(101) },
      { words: 'thamel', limit: 9 },
    ]) {
      const response = await search(client, body)
      assert.equal(response.status, 422, response.text)
    }
    assert.lengthOf(asked, 0)
  })

  test('T-IAM-115 one network may search thirty times a minute', async ({ assert }) => {
    const client = await visitor()
    for (let n = 0; n < 30; n++) {
      const response = await search(client, { words: 'thamel' })
      assert.equal(response.status, 200, response.text)
    }
    const response = await search(client, { words: 'thamel' })
    assert.equal(response.status, 429, response.text)
  })
})
