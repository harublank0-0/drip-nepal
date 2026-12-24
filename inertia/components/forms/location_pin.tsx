import { lazy, Suspense, useRef, useState, useSyncExternalStore } from 'react'
import { usePage } from '@inertiajs/react'
import { MapPinIcon } from 'lucide-react'
import {
  isRough,
  mapsUrl,
  movedPin,
  readPin,
  searchedPin,
  type LocationPin,
} from '@shared/location/pin'
import { NO_LOCATION_SERVICES, type LocationServices } from '@shared/location/services'
import type { FillState } from '~/hooks/use_address_fill'
import { PENDING_BUTTON, TOUCH_BUTTON } from '~/lib/forms'
import { t } from '~/lib/i18n'
import { Button } from '~/components/ui/button'
import { Field, FieldDescription } from '~/components/ui/field'
import { LoadBoundary } from '~/components/common/load_boundary'
import { PlaceSearch } from '~/components/forms/place_search'

/*
 * `LocationPinField` (docs/08 §4.3): the optional delivery location of an
 * address, found by name (`PlaceSearch`) or taken from the phone with "Use my
 * current location" and only then: the browser asks for permission when the
 * button is used, never on load. The
 * reading is shown with how accurate it is, can be checked on Google Maps,
 * taken again or removed, and one wider than 100 m is called rough. A refusal,
 * a failure or a place outside Nepal is said in words, with whether an earlier
 * reading is kept, and the address goes on either way. Coordinates are never
 * printed.
 *
 * It sits above the place, because the pin also fills it (`useAddressFill`):
 * `fill` says what that did, and offers the looked-up address when it differs.
 * With a pin, a map shows where it is, and "Move the pin" lets it be put on
 * the door (`location_map.tsx`, loaded only then). The search, the filling
 * and the map are each offered only when their service is configured
 * (`location_services`); they are off by default.
 */
type Status = 'idle' | 'locating' | 'denied' | 'unavailable' | 'outside'
/** How a new pin came: read from the phone, searched for, or moved on the map. */
export type PinSource = 'device' | 'search' | 'move'

// Leaflet needs a browser, so the map is never drawn on the server.
const LocationMap = lazy(() => import('~/components/forms/location_map'))
const never = () => () => {}

const LINK = 'text-link inline-flex min-h-11 items-center underline underline-offset-4 md:min-h-8'
const WAIT_MS = 20_000

export function LocationPinField({
  id,
  value,
  note,
  label,
  help,
  searchHelp,
  fill,
  onChange,
}: {
  id: string
  value: LocationPin | null
  // For an address that is not a customer's delivery: its name, and what it is for,
  // without and with the search.
  label?: string
  help?: string
  searchHelp?: string
  // Said instead of the pin's state, such as that a saved pin goes with the old place.
  note?: string
  // What filling the address from the pin did, and whether it still differs from the form.
  fill: { state: FillState; differs: boolean; useGuess: () => void }
  onChange: (pin: LocationPin | null, source: PinSource) => void
}) {
  const services =
    usePage<{ location_services?: LocationServices }>().props.location_services ??
    NO_LOCATION_SERVICES
  const [status, setStatus] = useState<Status>('idle')
  const locating = status === 'locating'
  const inBrowser = useSyncExternalStore(
    never,
    () => true,
    () => false
  )
  const [moving, setMoving] = useState(false)
  // A pin that leaves the page (removed, or dropped for another place) ends the moving, so
  // its return does not pull focus to the map.
  if (moving && !value) setMoving(false)
  const main = useRef<HTMLButtonElement>(null)
  // The reading being waited for: "Remove" moves on, so a late answer is ignored.
  const reading = useRef(0)

  function remove() {
    reading.current += 1
    setStatus('idle')
    setMoving(false)
    onChange(null, 'device')
    // The button that was pressed leaves the page with the pin (WCAG 2.4.3).
    main.current?.focus()
  }

  function useAddress() {
    fill.useGuess()
    // The button that was pressed leaves the page once the form agrees (WCAG 2.4.3).
    main.current?.focus()
  }

  function locate() {
    if (locating) return
    if (!('geolocation' in navigator)) {
      setStatus('unavailable')
      return
    }
    setStatus('locating')
    reading.current += 1
    const asked = reading.current
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        if (asked !== reading.current) return
        const pin = readPin(coords)
        setStatus(pin ? 'idle' : 'outside')
        if (pin) onChange(pin, 'device')
      },
      (error) => {
        if (asked !== reading.current) return
        setStatus(error.code === error.PERMISSION_DENIED ? 'denied' : 'unavailable')
      },
      { enableHighAccuracy: true, timeout: WAIT_MS, maximumAge: 0 }
    )
  }

  // A pin from the search or the map, which ends any reading still awaited.
  function place(pin: LocationPin | null, source: PinSource) {
    reading.current += 1
    setStatus(pin ? 'idle' : 'outside')
    if (pin) onChange(pin, source)
    return pin !== null
  }

  // Why the last try gave no pin, and that the one added before is still there.
  function failure(text: string) {
    return value ? `${text} ${t('account.addresses.form.location_kept')}` : text
  }

  // Why the last try failed, or null.
  function refusal() {
    if (status === 'denied') return t('account.addresses.form.location_denied')
    if (status === 'unavailable') return t('account.addresses.form.location_unavailable')
    if (status === 'outside') return t('account.addresses.form.location_outside')
    return null
  }

  function message() {
    if (status === 'locating') return t('account.addresses.form.location_locating')
    // A failed try never hides the note, which says the pin is not used.
    const failed = refusal()
    if (failed) return note ? `${failed} ${note}` : failure(failed)
    if (note) return note
    if (!value) return null
    if (moving) return t('account.addresses.form.location_move_help')
    // Moving the pin needs the map, so it is offered only with one.
    if (value.near)
      return services.map_tiles
        ? t('account.addresses.form.location_near_move', { place: value.near })
        : t('account.addresses.form.location_near', { place: value.near })
    const metres = value.accuracy_m
    if (metres === 0) return t('account.addresses.form.location_placed')
    return isRough(value)
      ? t('account.addresses.form.location_rough', { metres })
      : t('account.addresses.form.location_added', { metres })
  }

  function filling() {
    if (fill.state.kind === 'looking') return t('account.addresses.form.location_filling')
    if (fill.state.kind === 'filled') return t('account.addresses.form.location_filled')
    if (fill.state.kind === 'partly') return t('account.addresses.form.location_partly')
    if (fill.state.kind === 'unread') return t('account.addresses.form.location_unread')
    return fill.differs ? t('account.addresses.form.location_differs') : null
  }

  return (
    <Field aria-labelledby={`${id}-label`}>
      <p id={`${id}-label`} className="text-sm font-medium">
        {label ?? t('account.addresses.form.location')}
      </p>
      <FieldDescription id={`${id}-help`}>
        {services.search
          ? (searchHelp ?? t('account.addresses.form.location_help_search'))
          : (help ?? t('account.addresses.form.location_help'))}
      </FieldDescription>
      {services.search && <PlaceSearch onPick={(found) => place(searchedPin(found), 'search')} />}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        {/* aria-disabled, not disabled, while busy: it keeps focus (08 §7.1). */}
        <Button
          ref={main}
          id={id}
          type="button"
          variant="outline"
          className={`${TOUCH_BUTTON} ${PENDING_BUTTON}`}
          aria-disabled={locating || undefined}
          aria-describedby={`${id}-help`}
          onClick={locate}
        >
          <MapPinIcon aria-hidden="true" />
          {value
            ? t('account.addresses.form.location_again')
            : t('account.addresses.form.location_use')}
        </Button>
        {value && (
          <>
            <a href={mapsUrl(value)} target="_blank" rel="noreferrer" className={LINK}>
              {t('account.addresses.form.location_check')}
            </a>
            {services.map_tiles && (
              <button
                type="button"
                className={LINK}
                aria-pressed={moving}
                onClick={() => setMoving(!moving)}
              >
                {moving
                  ? t('account.addresses.form.location_move_done')
                  : t('account.addresses.form.location_move')}
              </button>
            )}
            <button type="button" className={LINK} onClick={remove}>
              {t('account.addresses.form.location_remove')}
            </button>
          </>
        )}
      </div>
      {/* Always in the page and never hidden, so each change is announced (08 §9.1). */}
      <p role="status" className="text-sm">
        {[message(), filling()].filter(Boolean).join(' ')}
      </p>
      {fill.differs && (
        <button type="button" className={`${LINK} self-start`} onClick={useAddress}>
          {t('account.addresses.form.location_use_address')}
        </button>
      )}
      {value && inBrowser && services.map_tiles && (
        <LoadBoundary
          fallback={
            <p className="text-muted-foreground text-sm">
              {t('account.addresses.form.location_map_failed')}
            </p>
          }
        >
          <Suspense fallback={<div className="bg-muted h-44 w-full rounded-lg border" />}>
            <LocationMap
              tiles={services.map_tiles}
              pin={value}
              moving={moving}
              onMove={(latitude, longitude) => place(movedPin(latitude, longitude), 'move')}
            />
          </Suspense>
        </LoadBoundary>
      )}
    </Field>
  )
}
