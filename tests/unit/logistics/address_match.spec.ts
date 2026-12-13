import { test } from '@japa/runner'
import {
  districtOf,
  localLevelOf,
  provinceCodeOf,
  toleOf,
  wardOf,
} from '#modules/logistics/domain/address_match'

/*
 * T-IAM-114 (the place read from a delivery pin; docs/06 §13.2): the replies of
 * OpenStreetMap's reverse lookup, as it answered for these towns on 2026-12-13,
 * matched to our reference names. A name that is not clearly one place is left
 * for the customer to choose.
 */
const named = (...names: string[]) => names.map((name, index) => ({ code: String(index), name }))

const DISTRICTS = named('Chitawan', 'Dhanusa', 'Banke', 'Mustang', 'Ilam', 'Kavrepalanchok')
const NAWALPARASI = named('Nawalparasi (East)', 'Kaski', 'Parbat')
const level = (name: string, wardCount: number) => ({ code: name, name, wardCount })
const MUSTANG = [
  level('Gharpajhong Rural Municipality', 5),
  level('Thasang Rural Municipality', 5),
  level('Lomanthang Rural Municipality', 5),
]
const BANKE = [
  level('Nepalganj Sub-Metropolitan City', 23),
  level('Janaki Rural Municipality', 6),
  level('Kohalpur Municipality', 15),
]
const DHANUSA = [
  level('Janak Nandini Rural Municipality', 6),
  level('Janakpurdham Sub-Metropolitan City', 25),
]

test.group('T-IAM-114 the place read from a delivery pin', () => {
  test('T-IAM-114 the province comes from its ISO code', ({ assert }) => {
    assert.equal(provinceCodeOf({ 'ISO3166-2-lvl4': 'NP-P3' }), '3')
    assert.isNull(provinceCodeOf({ 'ISO3166-2-lvl4': 'IN-BR' }))
    assert.isNull(provinceCodeOf({}))
  })

  test('T-IAM-114 a district is matched through a spelling difference and a trailing "District"', ({
    assert,
  }) => {
    const nameOf = (county: string, districts = DISTRICTS) =>
      districtOf({ county }, districts)?.name ?? null
    assert.equal(nameOf('Chitwan'), 'Chitawan')
    assert.equal(nameOf('Dhanusha'), 'Dhanusa')
    assert.equal(nameOf('Ilam District'), 'Ilam')
    assert.equal(nameOf('Kavrepalanchowk'), 'Kavrepalanchok')
    assert.equal(nameOf('Nawalpur District', NAWALPARASI), 'Nawalparasi (East)')
    assert.isNull(nameOf('Kathmandu'))
    assert.isNull(districtOf({}, DISTRICTS))
  })

  test('T-IAM-114 a local level is matched by any of the names the reply gives', ({ assert }) => {
    const nepalgunj = {
      municipality: 'NSMC-24 | Khas Karkando',
      city: 'Nepalgunj',
      city_district: 'Nepalgunj-10',
    }
    assert.equal(localLevelOf(nepalgunj, BANKE)?.name, 'Nepalganj Sub-Metropolitan City')
    const jomsom = {
      municipality: 'Gharapjhong',
      village: 'Syāng',
      city_district: 'Gharapjhong-04',
    }
    assert.equal(localLevelOf(jomsom, MUSTANG)?.name, 'Gharpajhong Rural Municipality')
    // A shorter name of one place only.
    assert.equal(
      localLevelOf({ city: 'Janakpur' }, DHANUSA)?.name,
      'Janakpurdham Sub-Metropolitan City'
    )
    assert.isNull(localLevelOf({ city: 'Pokhara' }, BANKE))
  })

  test('T-IAM-114 a village or ward name is read only when the reply names no municipality', ({
    assert,
  }) => {
    const village = { village: 'Janaki' }
    assert.equal(localLevelOf(village, BANKE)?.name, 'Janaki Rural Municipality')
    assert.isNull(localLevelOf({ municipality: 'Somewhere Else', ...village }, BANKE))
  })

  test('T-IAM-114 two names as close as each other match neither', ({ assert }) => {
    const twins = [level('Sundarpur Municipality', 9), level('Sundarpul Municipality', 9)]
    assert.isNull(localLevelOf({ municipality: 'Sundarpu' }, twins))
    // The exact name still wins.
    assert.equal(localLevelOf({ municipality: 'Sundarpul' }, twins)?.name, 'Sundarpul Municipality')
  })

  test('T-IAM-114 the ward comes from the city district of that local level, within its wards', ({
    assert,
  }) => {
    const [gharpajhong] = MUSTANG
    assert.equal(wardOf({ city_district: 'Gharapjhong-04' }, gharpajhong), 4)
    assert.isNull(wardOf({ city_district: 'Gharapjhong-09' }, gharpajhong))
    assert.isNull(wardOf({ city_district: 'Thasang-02' }, gharpajhong))
    assert.isNull(wardOf({}, gharpajhong))
  })

  test('T-IAM-114 the area is a neighbourhood or village name, never a road or the town again', ({
    assert,
  }) => {
    const town = level('Kawasoti Municipality', 17)
    assert.equal(toleOf({ neighbourhood: 'Thamel', suburb: 'Elsewhere' }, town), 'Thamel')
    assert.equal(toleOf({ village: 'Syāng', road: '22DR007' }, town), 'Syāng')
    assert.isNull(toleOf({ road: 'Saptagandaki Chowk' }, town))
    assert.isNull(toleOf({ village: 'Kawasoti' }, town))
    assert.isNull(toleOf({ suburb: 'A' }, town))
  })
})
