import { test } from '@japa/runner'
import {
  destinationBranch,
  pickupBranch,
  type BranchCandidate,
} from '#modules/logistics/domain/branch_choice'

/*
 * T-CHK-021 (docs/05 §3.3): which two branches price a delivery. The pickup
 * branch is one the courier assigns to the account; the destination is the
 * one that covers the customer's place, else the nearest to their pin.
 */

const branch = (
  name: string,
  districtCode: string,
  coveredAreas: string | null = null,
  at: [number, number] | null = null
): BranchCandidate => ({
  name,
  districtCode,
  coveredAreas,
  latitude: at?.[0] ?? null,
  longitude: at?.[1] ?? null,
})

const KTM = '306'
const SANKHU = branch('SANKHU', KTM, 'SANKHU, THALI DANCHI, GAGALPHEDI', [27.7275, 85.4613])
const TINKUNE = branch('TINKUNE', KTM, null, [27.6866, 85.3479])
const KOTESHWOR = branch('KOTESHWOR', KTM, 'JADIBUTI, SHANTINAGAR', [27.6781, 85.3499])
const POKHARA = branch('POKHARA', '405', 'MAHENDRAPOOL, PARSYANG', [28.2099, 83.9833])
const ALL = [SANKHU, TINKUNE, KOTESHWOR, POKHARA]

const place = (values: Partial<Parameters<typeof destinationBranch>[1]> = {}) => ({
  districtCode: KTM,
  localLevelName: 'Kathmandu Metropolitan City',
  areaTole: null,
  pin: null,
  ...values,
})

test.group('T-CHK-021 the destination branch', () => {
  test('a branch named by the area or tole, or covering it, is chosen', ({ assert }) => {
    for (const [areaTole, expected] of [
      ['Thali Danchi, near the temple', 'SANKHU'],
      ['Jadibuti', 'KOTESHWOR'],
      ['koteshwor-32', 'KOTESHWOR'],
    ] as const) {
      assert.equal(destinationBranch(ALL, place({ areaTole }), 'TINKUNE')?.name, expected)
    }
  })

  test('a part of a word is not a match', ({ assert }) => {
    const found = destinationBranch(ALL, place({ areaTole: 'Sankhuwa Marg' }), 'TINKUNE')
    assert.equal(found?.name, 'TINKUNE')
  })

  test('else the branch of the local level, without its "Municipality"', ({ assert }) => {
    const branches = [branch('BANEPA', '307'), branch('PANAUTI', '307')]
    const found = destinationBranch(
      branches,
      place({ districtCode: '307', localLevelName: 'Panauti Municipality' }),
      null
    )
    assert.equal(found?.name, 'PANAUTI')
  })

  test('else the nearest to the customer’s pin', ({ assert }) => {
    const pin = { latitude: 27.729, longitude: 85.46 }
    assert.equal(destinationBranch(ALL, place({ pin }), 'TINKUNE')?.name, 'SANKHU')
  })

  test('else the pickup branch when it is in the district, not the first by name', ({ assert }) => {
    assert.equal(destinationBranch(ALL, place(), 'TINKUNE')?.name, 'TINKUNE')
    assert.equal(destinationBranch(ALL, place(), null)?.name, 'KOTESHWOR')
  })

  test('a district with no branch has none, whatever an address says', ({ assert }) => {
    // "Pokhara Road" must not send a Lalitpur parcel to the Pokhara branch.
    for (const areaTole of ['Pokhara Road', 'Parsyang']) {
      const found = destinationBranch(ALL, place({ districtCode: '308', areaTole }), 'TINKUNE')
      assert.isNull(found)
    }
  })

  test('a branch named for the place beats one that only covers it, the pickup too', ({
    assert,
  }) => {
    const covering = branch('AAA HUB', KTM, 'BANESHWOR')
    const named = branch('BANESHWOR', KTM)
    const found = destinationBranch([covering, named], place({ areaTole: 'Baneshwor' }), 'AAA HUB')
    assert.equal(found?.name, 'BANESHWOR')
  })

  test('of several that cover the place, the nearest to the pin wins over the pickup', ({
    assert,
  }) => {
    const west = branch('WEST', KTM, 'RING ROAD', [27.7, 85.28])
    const east = branch('EAST', KTM, 'RING ROAD', [27.69, 85.35])
    const found = destinationBranch(
      [west, east],
      place({ areaTole: 'Ring Road', pin: { latitude: 27.69, longitude: 85.36 } }),
      'WEST'
    )
    assert.equal(found?.name, 'EAST')
  })
})

test.group('T-CHK-021 the pickup branch', () => {
  test('one of the account’s assigned branches, the pickup district’s first', ({ assert }) => {
    assert.equal(pickupBranch(ALL, ['tinkune'], '405')?.name, 'TINKUNE')
    assert.equal(pickupBranch([branch('SPACED ', KTM)], [' spaced'], KTM)?.name, 'SPACED ')
    assert.equal(pickupBranch(ALL, ['POKHARA', 'TINKUNE'], KTM)?.name, 'TINKUNE')
    assert.equal(pickupBranch(ALL, ['POKHARA', 'TINKUNE'], '999')?.name, 'POKHARA')
  })

  test('outside the pickup district, the assigned branch nearest the pickup pin', ({ assert }) => {
    const pin = { latitude: 28.2, longitude: 83.99 }
    assert.equal(pickupBranch(ALL, ['TINKUNE', 'POKHARA'], '999', pin)?.name, 'POKHARA')
    // A branch of the pickup district still comes first.
    assert.equal(pickupBranch(ALL, ['TINKUNE', 'POKHARA'], KTM, pin)?.name, 'TINKUNE')
    // With no assigned list, the district's nearest.
    const near = { latitude: 27.73, longitude: 85.46 }
    assert.equal(pickupBranch(ALL, null, KTM, near)?.name, 'SANKHU')
  })

  test('without a usable assigned list, a branch of the pickup district, else none', ({
    assert,
  }) => {
    assert.equal(pickupBranch(ALL, null, KTM)?.name, 'KOTESHWOR')
    assert.equal(pickupBranch(ALL, ['UNKNOWN'], '405')?.name, 'POKHARA')
    assert.isNull(pickupBranch(ALL, null, '999'))
  })
})
