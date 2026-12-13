import { useState } from 'react'
import { MapPinIcon } from 'lucide-react'
import { isRough, mapsUrl, readPin, type LocationPin } from '@shared/location/pin'
import { PENDING_BUTTON, TOUCH_BUTTON } from '~/lib/forms'
import { t } from '~/lib/i18n'
import { Button } from '~/components/ui/button'
import { Field, FieldDescription } from '~/components/ui/field'

/*
 * `LocationPinField` (docs/08 §4.3): the optional delivery location of an
 * address, taken from the phone with "Use my current location" and only then:
 * the browser asks for permission when the button is used, never on load. The
 * reading is shown with how accurate it is, can be checked on Google Maps,
 * taken again or removed, and one wider than 100 m is called rough. A refusal,
 * a failure or a place outside Nepal is said in words and the address goes on
 * without it. Coordinates are never printed.
 */
type Status = 'idle' | 'locating' | 'denied' | 'unavailable' | 'outside'

const LINK = 'text-link inline-flex min-h-11 items-center underline underline-offset-4 md:min-h-8'
const WAIT_MS = 20_000

export function LocationPinField({
  id,
  value,
  note,
  onChange,
}: {
  id: string
  value: LocationPin | null
  // Said instead of the pin's state, such as that a saved pin goes with the old place.
  note?: string
  onChange: (pin: LocationPin | null) => void
}) {
  const [status, setStatus] = useState<Status>('idle')
  const locating = status === 'locating'

  function locate() {
    if (locating) return
    if (!('geolocation' in navigator)) {
      setStatus('unavailable')
      return
    }
    setStatus('locating')
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        const pin = readPin(coords)
        setStatus(pin ? 'idle' : 'outside')
        if (pin) onChange(pin)
      },
      (error) => setStatus(error.code === error.PERMISSION_DENIED ? 'denied' : 'unavailable'),
      { enableHighAccuracy: true, timeout: WAIT_MS, maximumAge: 0 }
    )
  }

  function message() {
    if (status === 'locating') return t('account.addresses.form.location_locating')
    if (status === 'denied') return t('account.addresses.form.location_denied')
    if (status === 'unavailable') return t('account.addresses.form.location_unavailable')
    if (status === 'outside') return t('account.addresses.form.location_outside')
    if (note) return note
    if (!value) return null
    const metres = value.accuracy_m
    return isRough(value)
      ? t('account.addresses.form.location_rough', { metres })
      : t('account.addresses.form.location_added', { metres })
  }

  return (
    <Field aria-labelledby={`${id}-label`}>
      <p id={`${id}-label`} className="text-sm font-medium">
        {t('account.addresses.form.location')}
      </p>
      <FieldDescription id={`${id}-help`}>
        {t('account.addresses.form.location_help')}
      </FieldDescription>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        {/* aria-disabled, not disabled, while busy: it keeps focus (08 §7.1). */}
        <Button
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
            <button
              type="button"
              className={LINK}
              onClick={() => {
                setStatus('idle')
                onChange(null)
              }}
            >
              {t('account.addresses.form.location_remove')}
            </button>
          </>
        )}
      </div>
      {/* Always in the page, so each change is announced (08 §9.1). */}
      <p role="status" className="text-sm empty:hidden">
        {message()}
      </p>
    </Field>
  )
}
