/*
 * Filling an address from a delivery pin (docs/08 §4.3): what `lookUpAddress`
 * answers, and what of it goes into the form. Shared by the server and the
 * address forms. Pure.
 */
import { ADDRESS_LIMITS } from '../constants/limits.js'
import { ROUGH_ACCURACY_M } from './pin.js'

/** The place at a pin (docs/06 §13.2); null for every part that is not clear. */
export type AddressGuess = {
  province_code: string | null
  district_code: string | null
  local_level_code: string | null
  ward_no: number | null
  area_tole: string | null
}

const PLACE = ['province_code', 'district_code', 'local_level_code', 'ward_no'] as const

/** The members of an address form the guess can fill, as the form holds them. */
export type FilledValues = Record<(typeof PLACE)[number] | 'area_tole', string>

const placeOf = (guess: AddressGuess): Omit<FilledValues, 'area_tole'> => ({
  province_code: guess.province_code ?? '',
  district_code: guess.district_code ?? '',
  local_level_code: guess.local_level_code ?? '',
  ward_no: guess.ward_no === null ? '' : String(guess.ward_no),
})

/** Whether the guess names another place than a part already chosen. */
export function disagrees(current: FilledValues, guess: AddressGuess) {
  const named = placeOf(guess)
  return PLACE.some(
    (key) => current[key] !== '' && named[key] !== '' && current[key] !== named[key]
  )
}

/**
 * What a new pin fills: the parts of the place still unchosen, and the area
 * while it is empty. Null, filling nothing, when the guess disagrees.
 */
export function fillEmpty(
  current: FilledValues,
  guess: AddressGuess
): Partial<FilledValues> | null {
  if (disagrees(current, guess)) return null
  const named = placeOf(guess)
  const changes: Partial<FilledValues> = {}
  for (const key of PLACE) {
    if (current[key] === '' && named[key] !== '') changes[key] = named[key]
  }
  if (current.area_tole.trim() === '' && guess.area_tole) changes.area_tole = guess.area_tole
  return changes
}

/**
 * The guess over what was chosen, when the customer asks for it: its whole
 * place, emptying the parts it cannot name, and its area when it has one.
 */
export function fillOver(guess: AddressGuess): Partial<FilledValues> {
  return { ...placeOf(guess), ...(guess.area_tole ? { area_tole: guess.area_tole } : {}) }
}

// A reading wider than this is not looked up at all: it could be anywhere in town.
// A reading wider than this says which part of a district, not which place.
export const LOOK_UP_MAX_M = 2000

/**
 * What a reading this precise can name (metres): a rough one no ward or area,
 * which may be the next one over, and one past 2 km nothing.
 */
export function guessFrom(guess: AddressGuess, accuracy: number): AddressGuess | null {
  if (accuracy > LOOK_UP_MAX_M) return null
  return accuracy > ROUGH_ACCURACY_M ? { ...guess, ward_no: null, area_tole: null } : guess
}
/**
 * The guess with a searched place's name as its area, when the lookup named
 * none: "Civil Mall" of "Civil Mall, Sundhara" is where the courier looks.
 */
export function namedAfter(guess: AddressGuess, near: string | undefined): AddressGuess {
  if (guess.area_tole || !near) return guess
  const name = near.split(',')[0].trim()
  const length = [...name].length
  const { min, max } = ADDRESS_LIMITS.areaTole
  return length >= min && length <= max ? { ...guess, area_tole: name } : guess
}
