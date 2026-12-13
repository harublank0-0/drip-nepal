import { test } from '@japa/runner'
import { disagrees, fillEmpty, fillOver, guessFrom, type AddressGuess } from '#shared/location/fill'
import { mapEmbedUrl } from '#shared/location/pin'

/*
 * T-UI-065 (filling an address from the delivery pin; docs/08 §4.3): what the
 * lookup names fills only what the customer has not chosen; a place that
 * disagrees with theirs changes nothing until they ask for it.
 */
const guess: AddressGuess = {
  province_code: '3',
  district_code: '306',
  local_level_code: '30608',
  ward_no: 26,
  area_tole: 'Thamel',
}
const empty = {
  province_code: '',
  district_code: '',
  local_level_code: '',
  ward_no: '',
  area_tole: '',
}

test.group('T-UI-065 filling an address from the delivery pin', () => {
  test('T-UI-065 an empty address takes the whole guess', ({ assert }) => {
    assert.deepEqual(fillEmpty(empty, guess), {
      province_code: '3',
      district_code: '306',
      local_level_code: '30608',
      ward_no: '26',
      area_tole: 'Thamel',
    })
  })

  test('T-UI-065 what the customer chose or typed stays, and the rest is filled', ({ assert }) => {
    const chosen = { ...empty, province_code: '3', district_code: '306', area_tole: 'Chhetrapati' }
    assert.deepEqual(fillEmpty(chosen, guess), { local_level_code: '30608', ward_no: '26' })
    // Parts the lookup could not name are left alone.
    assert.deepEqual(fillEmpty(empty, { ...guess, local_level_code: null, ward_no: null }), {
      province_code: '3',
      district_code: '306',
      area_tole: 'Thamel',
    })
  })

  test('T-UI-065 a guess that disagrees with a chosen part fills nothing', ({ assert }) => {
    const elsewhere = { ...empty, province_code: '3', district_code: '308' }
    assert.isTrue(disagrees(elsewhere, guess))
    assert.isNull(fillEmpty(elsewhere, guess))
    assert.isFalse(disagrees(empty, guess))
  })

  test('T-UI-065 asked for, the guess replaces the place, clearing what it cannot name', ({
    assert,
  }) => {
    const chosen = {
      province_code: '4',
      district_code: '405',
      local_level_code: '40504',
      ward_no: '6',
      area_tole: 'Baidam',
    }
    assert.deepEqual(fillOver({ ...guess, ward_no: null, area_tole: null }), {
      province_code: '3',
      district_code: '306',
      local_level_code: '30608',
      ward_no: '',
    })
    assert.deepEqual({ ...chosen, ...fillOver(guess) }, fillEmpty(empty, guess))
  })

  test("T-UI-065 the map preview is OpenStreetMap's embed around the pin, with its marker", ({
    assert,
  }) => {
    assert.equal(
      mapEmbedUrl({ latitude: 27.715412, longitude: 85.312178, accuracy_m: 14 }),
      'https://www.openstreetmap.org/export/embed.html?bbox=85.309678%2C27.713912%2C85.314678%2C27.716912&layer=mapnik&marker=27.715412%2C85.312178'
    )
  })

  test('T-UI-065 a rough reading names no ward or area, and one past 2 km names nothing', ({
    assert,
  }) => {
    assert.deepEqual(guessFrom(guess, 100), guess)
    assert.deepEqual(guessFrom(guess, 350), { ...guess, ward_no: null, area_tole: null })
    assert.deepEqual(guessFrom(guess, 2000), { ...guess, ward_no: null, area_tole: null })
    assert.isNull(guessFrom(guess, 2001))
  })
})
