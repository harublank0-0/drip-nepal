import { test } from '@japa/runner'
import { forgetAddressAnswers } from '#modules/logistics/actions/look_up_address'
import type { GeocodedAddress } from '#modules/logistics/domain/address_match'
import { swapGeocoder } from '#modules/logistics/providers/geocoder'
import { clientNetwork } from '#modules/platform/rate_limits'
import { forgetKeys, guest, postJson, type Guest } from '#tests/support/identity'

/*
 * T-IAM-114 (docs/06 §13.2 `lookUpAddress`; 01 AC-FR-IAM-012-7): the place at
 * a delivery pin, from the replies OpenStreetMap gave for these towns on
 * 2026-12-13, against the real location reference data.
 */
const LOOKUP = '/api/v1/locations/address-lookup'

const reply = (province: string, county: string, ward: string, more: GeocodedAddress = {}) => ({
  'ISO3166-2-lvl4': `NP-P${province}`,
  county,
  'city_district': ward,
  ...more,
})

const THAMEL = reply('3', 'Kathmandu', 'Kathmandu-26', {
  city: 'Kathmandu Metropolitan City',
  neighbourhood: 'Thamel',
})

// [the reply, district, local level, ward, area] as they come out of the reference data.
const TOWNS = [
  [THAMEL, '306', '30608', 26, 'Thamel'],
  [
    reply('3', 'Chitwan', 'Bharatpur-10', {
      municipality: 'Bharatpur',
      neighbourhood: 'Chaubiskothi',
    }),
    '313',
    /^313\d\d$/,
    10,
    'Chaubiskothi',
  ],
  [reply('2', 'Dhanusha', 'Janakpur-04', { city: 'Janakpur' }), '203', /^203\d\d$/, 4, null],
  [
    reply('4', 'Mustang', 'Gharapjhong-04', { municipality: 'Gharapjhong', village: 'Syāng' }),
    '403',
    /^403\d\d$/,
    4,
    'Syāng',
  ],
  [
    reply('4', 'Nawalpur District', 'Kawasoti-02', { town: 'Kawasoti' }),
    '408',
    /^408\d\d$/,
    2,
    null,
  ],
  [
    reply('5', 'Banke', 'Nepalgunj-10', {
      city: 'Nepalgunj',
      municipality: 'NSMC-24 | Khas Karkando',
    }),
    '511',
    /^511\d\d$/,
    10,
    null,
  ],
] as const

type Guess = {
  province_code: string | null
  district_code: string | null
  local_level_code: string | null
  ward_no: number | null
  area_tole: string | null
}
const NOTHING: Guess = {
  province_code: null,
  district_code: null,
  local_level_code: null,
  ward_no: null,
  area_tole: null,
}
const PIN = { latitude: 27.715412, longitude: 85.312178 }

test.group('T-IAM-114 lookUpAddress', (group) => {
  let asked: [number, number][] = []
  let answer: GeocodedAddress | null = null
  const networks: string[] = []
  const freeService = () => forgetKeys('place_lookup_out', 'site')

  async function visitor() {
    const client = await guest()
    networks.push(clientNetwork(client.ip))
    return client
  }
  async function lookUp(client: Guest, body: unknown = PIN) {
    const response = await postJson(client, LOOKUP, body)
    return { response, data: response.body.data as Guess }
  }

  group.each.setup(async () => {
    asked = []
    answer = THAMEL
    forgetAddressAnswers()
    await freeService()
    const restore = swapGeocoder({
      async reverse(latitude, longitude) {
        asked.push([latitude, longitude])
        return answer
      },
    })
    return async () => {
      restore()
      await freeService()
      for (const network of networks.splice(0)) await forgetKeys('place_lookup_ip', network)
    }
  })

  test('T-IAM-114 the replies of real towns become our codes, ward and area', async ({
    assert,
  }) => {
    for (const [index, [address, district, level, ward, area]] of TOWNS.entries()) {
      answer = address
      await freeService()
      const client = await visitor()
      const { response, data } = await lookUp(client, {
        latitude: 27 + index / 100,
        longitude: 85,
      })
      assert.equal(response.status, 200, response.text)
      assert.equal(data.district_code, district, district)
      if (typeof level === 'string') assert.equal(data.local_level_code, level)
      else assert.match(data.local_level_code ?? '', level, district)
      assert.strictEqual(data.ward_no, ward, district)
      assert.strictEqual(data.area_tole, area, district)
    }
  })

  test('T-IAM-114 the service is asked for the point to four decimals, once for the same point', async ({
    assert,
  }) => {
    const client = await visitor()
    const first = await lookUp(client)
    const again = await lookUp(client, { latitude: 27.715404, longitude: 85.312191 })
    assert.deepEqual(again.data, first.data)
    assert.equal(first.data.local_level_code, '30608')
    assert.deepEqual(asked, [[27.7154, 85.3122]])
  })

  test('T-IAM-114 a second new point within the second, a failing service and an unknown place answer all null', async ({
    assert,
  }) => {
    const client = await visitor()
    await lookUp(client)
    const busy = await lookUp(client, { latitude: 28.2096, longitude: 83.9586 })
    assert.equal(busy.response.status, 200, busy.response.text)
    assert.deepEqual(busy.data, NOTHING)
    assert.lengthOf(asked, 1)

    await freeService()
    answer = null
    const failed = await lookUp(client, { latitude: 28.2, longitude: 83.9 })
    assert.equal(failed.response.status, 200, failed.response.text)
    assert.deepEqual(failed.data, NOTHING)

    await freeService()
    answer = { county: 'Gorakhpur' }
    const abroad = await lookUp(client, { latitude: 27.5, longitude: 83.4 })
    assert.deepEqual(abroad.data, NOTHING)
  })

  test('T-IAM-114 a point outside Nepal, as text, or with another member is 422 and asks nothing', async ({
    assert,
  }) => {
    const client = await visitor()
    for (const body of [
      { latitude: 19.07, longitude: 72.87 },
      { latitude: '27.7', longitude: 85.3 },
      { ...PIN, accuracy_m: 14 },
    ]) {
      const { response } = await lookUp(client, body)
      assert.equal(response.status, 422, response.text)
    }
    assert.lengthOf(asked, 0)
  })

  test('T-IAM-114 one network may ask five times a minute', async ({ assert }) => {
    const client = await visitor()
    for (let n = 0; n < 5; n++) {
      const { response } = await lookUp(client)
      assert.equal(response.status, 200, response.text)
    }
    const { response } = await lookUp(client)
    assert.equal(response.status, 429, response.text)
  })
})
