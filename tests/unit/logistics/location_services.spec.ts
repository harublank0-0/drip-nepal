import { readFileSync } from 'node:fs'
import { test } from '@japa/runner'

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
})
