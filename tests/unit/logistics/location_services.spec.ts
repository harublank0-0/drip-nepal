import { readFileSync } from 'node:fs'
import { test } from '@japa/runner'
import { envSchema } from '#start/env_schema'
import { LEGAL_DOCUMENTS } from '#modules/platform/legal_documents'

/*
 * T-IAM-116 (docs/07 §7.3): the delivery location's outside services (address
 * lookup, place search, map tiles) are off until configured. Their public
 * servers ask not to be sent personal data, so none of them is a default.
 */
test.group('T-IAM-116 the location services are off by default', () => {
  test('T-IAM-116 the configuration names no public server to fall back on', ({ assert }) => {
    const config = readFileSync(new URL('../../../config/logistics.ts', import.meta.url), 'utf8')
    for (const host of ['nominatim.openstreetmap', 'photon.komoot', 'tile.openstreetmap']) {
      assert.notInclude(config, host)
    }
  })

  test('T-IAM-116 a map tile address must be a URL with {z}, {x} and {y} and nothing else in braces', ({
    assert,
  }) => {
    const read = (value?: string) => envSchema.MAP_TILES_URL('MAP_TILES_URL', value)
    assert.isUndefined(read())
    assert.isUndefined(read(''))
    assert.equal(
      read('https://tiles.example.org/{z}/{x}/{y}.png'),
      'https://tiles.example.org/{z}/{x}/{y}.png'
    )
    for (const wrong of [
      'tiles.example.org/{z}/{x}/{y}.png',
      'https://{s}.tiles.example.org/{z}/{x}/{y}.png',
      'https://tiles.example.org/{z}/{x}.png',
    ]) {
      assert.throws(() => read(wrong), /MAP_TILES_URL/)
    }
  })

  test('T-IAM-116 the current privacy notice names who a location or a search goes to', ({
    assert,
  }) => {
    const version = LEGAL_DOCUMENTS.privacy.version
    const notice = readFileSync(
      new URL(`../../../resources/legal/privacy/${version}.md`, import.meta.url),
      'utf8'
    )
    for (const named of ['Photon', 'Komoot', 'Nominatim', 'OpenStreetMap', 'internet address']) {
      assert.include(notice, named)
    }
  })
})
