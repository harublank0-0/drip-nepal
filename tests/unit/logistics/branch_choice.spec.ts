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

  test('a district with no branch takes one that names the place, else none', ({ assert }) => {
    const covers = destinationBranch(
      ALL,
      place({ districtCode: '308', localLevelName: 'Godawari', areaTole: 'Parsyang' }),
      'TINKUNE'
    )
    assert.equal(covers?.name, 'POKHARA')
    const none = destinationBranch(
      ALL,
      place({
        districtCode: '308',
        localLevelName: 'Godawari',
        pin: { latitude: 27.6, longitude: 85.3 },
      }),
      'TINKUNE'
    )
    assert.isNull(none)
  })
})

test.group('T-CHK-021 the pickup branch', () => {
  test('one of the account’s assigned branches, the pickup district’s first', ({ assert }) => {
    assert.equal(pickupBranch(ALL, ['tinkune'], '405')?.name, 'TINKUNE')
    assert.equal(pickupBranch(ALL, ['POKHARA', 'TINKUNE'], KTM)?.name, 'TINKUNE')
    assert.equal(pickupBranch(ALL, ['POKHARA', 'TINKUNE'], '999')?.name, 'POKHARA')
  })

  test('without a usable assigned list, a branch of the pickup district, else none', ({
    assert,
  }) => {
    assert.equal(pickupBranch(ALL, null, KTM)?.name, 'KOTESHWOR')
    assert.equal(pickupBranch(ALL, ['UNKNOWN'], '405')?.name, 'POKHARA')
    assert.isNull(pickupBranch(ALL, null, '999'))
  })
})
