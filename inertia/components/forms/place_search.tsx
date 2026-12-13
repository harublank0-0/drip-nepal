import { useEffect, useRef, useState } from 'react'
import { PLACE_QUERY, type Place } from '@shared/location/search'
import { client } from '~/client'
import { t } from '~/lib/i18n'
import { Command, CommandInput, CommandItem, CommandList } from '~/components/ui/command'

/*
 * Finding a place by name for the delivery pin (docs/08 §4.3): suggestions
 * from `searchPlaces` while the words are typed, half a second after the last
 * one. Picking one sets the pin. The places are OpenStreetMap's, credited
 * under the list.
 */
const WAIT_MS = 500

type Answer = { query: string; places: Place[] }

export function PlaceSearch({ onPick }: { onPick: (place: Place) => void }) {
  const [query, setQuery] = useState('')
  const [answer, setAnswer] = useState<Answer | null>(null)
  const asked = useRef(0)
  const words = query.trim()

  useEffect(() => {
    asked.current += 1
    const mine = asked.current
    if (words.length < PLACE_QUERY.min) return
    const timer = setTimeout(async () => {
      let places: Place[] = []
      try {
        const response = await client.request('searchPlaces', {
          body: { words: words.slice(0, PLACE_QUERY.max) },
          timeout: 8000,
        })
        places = response.data
      } catch {
        // Offline, busy or refused: the list says nothing was found.
      }
      if (mine === asked.current) setAnswer({ query: words, places })
    }, WAIT_MS)
    return () => clearTimeout(timer)
  }, [words])

  const shown = words.length >= PLACE_QUERY.min && answer?.query === words ? answer.places : null

  function pick(place: Place) {
    setQuery('')
    setAnswer(null)
    onPick(place)
  }

  return (
    <Command
      shouldFilter={false}
      label={t('account.addresses.form.location_search')}
      className="h-auto rounded-lg border p-1"
    >
      <CommandInput
        value={query}
        onValueChange={setQuery}
        placeholder={t('account.addresses.form.location_search')}
        // Enter chooses a suggestion and never sends the address form.
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.preventDefault()
        }}
      />
      {shown && (
        <CommandList>
          {shown.map((place) => (
            <CommandItem
              key={`${place.name}|${place.context}`}
              value={`${place.name}|${place.context}`}
              onSelect={() => pick(place)}
              className="min-h-11 flex-col items-start gap-0"
            >
              <span>{place.name}</span>
              <span className="text-muted-foreground text-xs">{place.context}</span>
            </CommandItem>
          ))}
          <p className="text-muted-foreground px-2 py-1.5 text-xs" role="status">
            {shown.length === 0
              ? t('account.addresses.form.location_search_none')
              : t('account.addresses.form.location_search_credit')}
          </p>
        </CommandList>
      )}
    </Command>
  )
}
