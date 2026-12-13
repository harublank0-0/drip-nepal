import { test } from '@japa/runner'
import { PhotonPlaceSearch } from '#modules/logistics/providers/place_search'

/*
 * T-IAM-115, the adapter (docs/03 §11.1): what Photon is asked, and what of
 * its answer becomes a place: a name, where it is, and a point inside Nepal.
 */
const feature = (properties: Record<string, string>, lon = 85.3122, lat = 27.7154) => ({
  geometry: { coordinates: [lon, lat] },
  properties: { countrycode: 'NP', ...properties },
})

function adapter(
  body: () => Response | Promise<Response>,
  baseUrl: string | null = 'https://p.example'
) {
  const urls: URL[] = []
  const search = new PhotonPlaceSearch({
    baseUrl,
    userAgent: 'DripNepal/1 (+https://shop.example)',
    fetch: async (input) => {
      urls.push(new URL(String(input)))
      return body()
    },
  })
  return { search, urls }
}

test.group('T-IAM-115 the place search adapter', () => {
  test('T-IAM-115 it asks in English inside Nepal, and names each place and where it is', async ({
    assert,
  }) => {
    const { search, urls } = adapter(() =>
      Response.json({
        features: [
          feature({ name: 'Civil Mall', district: 'Sundhara', city: 'Kathmandu' }),
          feature({ name: 'Thamel', district: 'Kathmandu-26', city: 'Kathmandu' }),
          // The same name in the same place once, a nameless road by its street, and two left out.
          feature({ name: 'Thamel', district: 'Kathmandu-26', city: 'Kathmandu' }),
          feature({ street: 'Thamel Marg', city: 'Kathmandu' }),
          feature({ name: 'Raxaul', countrycode: 'IN' }, 84.85, 26.98),
          feature({ name: 'Nowhere' }, 72.87, 19.07),
        ],
      })
    )
    assert.deepEqual(await search.search('civil ma'), [
      { name: 'Civil Mall', context: 'Sundhara, Kathmandu', latitude: 27.7154, longitude: 85.3122 },
      { name: 'Thamel', context: 'Kathmandu-26, Kathmandu', latitude: 27.7154, longitude: 85.3122 },
      { name: 'Thamel Marg', context: 'Kathmandu', latitude: 27.7154, longitude: 85.3122 },
    ])
    const [url] = urls
    assert.equal(url.pathname, '/api/')
    assert.equal(url.searchParams.get('q'), 'civil ma')
    assert.equal(url.searchParams.get('lang'), 'en')
    assert.equal(url.searchParams.get('bbox'), '80,26,88.3,30.5')
  })

  test('T-IAM-115 a failure or no host is no places', async ({ assert }) => {
    for (const failure of [
      () => new Response('no', { status: 503 }),
      () => new Response('<html>'),
      () => Promise.reject(new TypeError('fetch failed')),
    ]) {
      assert.isNull(await adapter(failure).search.search('thamel'))
    }
    assert.isNull(
      await adapter(() => Response.json({ features: [] }), null).search.search('thamel')
    )
  })
})
