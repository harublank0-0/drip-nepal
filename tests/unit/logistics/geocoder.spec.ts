import { test } from '@japa/runner'
import { NominatimGeocoder } from '#modules/logistics/providers/geocoder'

/*
 * T-IAM-114, the adapter (docs/03 §11.1): what OpenStreetMap is asked, that it
 * is told who asks, and that every failure is no address.
 */
function adapter(
  answer: () => Response | Promise<Response>,
  baseUrl: string | null = 'https://nominatim.example'
) {
  const calls: { url: URL; headers: Headers }[] = []
  const geocoder = new NominatimGeocoder({
    baseUrl,
    userAgent: 'DripNepal/1 (+https://shop.example)',
    fetch: async (input, init) => {
      calls.push({ url: new URL(String(input)), headers: new Headers(init?.headers) })
      return answer()
    },
  })
  return { geocoder, calls }
}

test.group('T-IAM-114 the reverse lookup adapter', () => {
  test('T-IAM-114 it asks for the address at the point, in English, saying who asks', async ({
    assert,
  }) => {
    const { geocoder, calls } = adapter(() =>
      Response.json({ address: { county: 'Kathmandu', house_number: 14 } })
    )
    assert.deepEqual(await geocoder.reverse(27.7154, 85.3122), { county: 'Kathmandu' })
    const [{ url, headers }] = calls
    assert.equal(url.pathname, '/reverse')
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      'format': 'jsonv2',
      'lat': '27.7154',
      'lon': '85.3122',
      'zoom': '18',
      'addressdetails': '1',
      'accept-language': 'en',
    })
    assert.equal(headers.get('user-agent'), 'DripNepal/1 (+https://shop.example)')
  })

  test('T-IAM-114 a refusal, a broken answer, no address, a network fault or no host is no address', async ({
    assert,
  }) => {
    const failures = [
      () => new Response('slow down', { status: 429 }),
      () => new Response('<html>', { status: 200 }),
      () => Response.json({ error: 'Unable to geocode' }),
      () => Promise.reject(new TypeError('fetch failed')),
    ]
    for (const failure of failures) {
      assert.isNull(await adapter(failure).geocoder.reverse(27.7, 85.3))
    }
    const off = adapter(() => Response.json({ address: {} }), null)
    assert.isNull(await off.geocoder.reverse(27.7, 85.3))
    assert.lengthOf(off.calls, 0)
  })
})
