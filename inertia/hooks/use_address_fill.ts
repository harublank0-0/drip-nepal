import { useRef, useState } from 'react'
import { usePage } from '@inertiajs/react'
import {
  fillEmpty,
  fillOver,
  guessFrom,
  namedAfter,
  type AddressGuess,
  type FilledValues,
} from '@shared/location/fill'
import { placeKey, type LocationPin } from '@shared/location/pin'
import type { LocationServices } from '@shared/location/services'
import { client } from '~/client'

/*
 * Fills an address form from its delivery pin (docs/08 §4.3): asks
 * `lookUpAddress` once per new pin and fills only what is still empty
 * (`fillEmpty`). When the answer disagrees with what the customer chose, it is
 * kept, and `useGuess` puts it in if they ask. A later pin, or removing it,
 * makes an earlier answer count for nothing.
 */
export type FillState =
  // `filled`: the whole place is chosen now; `partly`: some of it is still for the customer.
  | { kind: 'idle' | 'looking' | 'filled' | 'partly' | 'unread' }
  | { kind: 'differs'; guess: AddressGuess }

const UNSURE: AddressGuess = {
  province_code: null,
  district_code: null,
  local_level_code: null,
  ward_no: null,
  area_tole: null,
}

async function lookUp({ latitude, longitude }: LocationPin): Promise<AddressGuess | null> {
  try {
    const answer = await client.request('lookUpAddress', {
      body: { latitude, longitude },
      timeout: 10_000,
    })
    return answer.data
  } catch {
    // Best effort: offline, busy or refused, the customer chooses the place by hand.
    return null
  }
}

export function useAddressFill({
  read,
  write,
}: {
  // The form's values as they are now, and the change to make to them.
  read: () => FilledValues
  write: (changes: Partial<FilledValues>) => void
}) {
  const [state, setState] = useState<FillState>({ kind: 'idle' })
  const asked = useRef(0)
  // Off unless a lookup server is configured: the address is then typed.
  const lookup =
    usePage<{ location_services?: LocationServices }>().props.location_services?.lookup ?? false

  async function look(pin: LocationPin | null) {
    asked.current += 1
    const mine = asked.current
    if (!pin || !lookup) {
      setState({ kind: 'idle' })
      return
    }
    setState({ kind: 'looking' })
    // A reading too rough to name anything is not sent.
    const answer = guessFrom(UNSURE, pin.accuracy_m) ? await lookUp(pin) : null
    if (mine !== asked.current) return
    const named = answer && guessFrom(answer, pin.accuracy_m)
    const guess = named && namedAfter(named, pin.near)
    if (!guess?.province_code) {
      setState({ kind: 'unread' })
      return
    }
    const changes = fillEmpty(read(), guess)
    if (!changes) {
      setState({ kind: 'differs', guess })
      return
    }
    if (Object.keys(changes).length === 0) {
      setState({ kind: 'idle' })
      return
    }
    put(changes)
  }

  function put(changes: Partial<FilledValues>) {
    write(changes)
    setState({ kind: placeKey(read()) === '' ? 'partly' : 'filled' })
  }

  function useGuess() {
    if (state.kind !== 'differs') return
    put(fillOver(state.guess))
  }

  // Nothing to say, as after a pin moved by hand: an answer still awaited counts for nothing.
  function reset() {
    asked.current += 1
    setState({ kind: 'idle' })
  }

  return { state, look, reset, useGuess }
}
