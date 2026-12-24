import { useEffect, useEffectEvent, useRef } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import type { LocationPin } from '@shared/location/pin'
import { t } from '~/lib/i18n'

/*
 * The map of a delivery pin (docs/08 §4.3), loaded only when there is one and
 * a tile server is configured: its tiles, OpenStreetMap data, credited on it. It is still until `moving`, so
 * scrolling past it on a phone cannot move the pin or trap the page. While
 * moving, the pin is dragged, or the map tapped, or the arrow keys pressed on
 * the pin (5 m, with Shift 50 m).
 */
const CREDIT =
  '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors'
// Drawn here, so no marker image is fetched.
const ICON = L.divIcon({
  className: '',
  html: '<svg width="30" height="40" viewBox="0 0 30 40" aria-hidden="true"><path d="M15 39C7 27 2 21 2 14a13 13 0 0 1 26 0c0 7-5 13-13 25Z" fill="var(--primary)" stroke="#fff" stroke-width="2"/><circle cx="15" cy="14" r="5" fill="#fff"/></svg>',
  iconSize: [30, 40],
  iconAnchor: [15, 40],
})
const STEP_M = 5
const METRES_PER_DEGREE = 111_320
const ARROWS: Record<string, [number, number]> = {
  ArrowUp: [1, 0],
  ArrowDown: [-1, 0],
  ArrowLeft: [0, -1],
  ArrowRight: [0, 1],
}
// Arrow presses are reported once they stop.
const SETTLE_MS = 500

export default function LocationMap({
  tiles,
  pin,
  moving,
  onMove,
}: {
  // The configured tile URL template.
  tiles: string
  pin: LocationPin
  moving: boolean
  // False when the point is refused (outside Nepal).
  onMove: (latitude: number, longitude: number) => boolean
}) {
  const box = useRef<HTMLDivElement>(null)
  const parts = useRef<{ map: L.Map; marker: L.Marker } | null>(null)
  const moved = useEffectEvent((at: L.LatLng) => {
    if (onMove(at.lat, at.lng)) return
    parts.current?.marker.setLatLng([pin.latitude, pin.longitude])
    parts.current?.map.panTo([pin.latitude, pin.longitude], { animate: false })
  })
  const start = useRef(pin)
  const template = useRef(tiles)

  useEffect(() => {
    const centre: L.LatLngTuple = [start.current.latitude, start.current.longitude]
    // No keyboard handlers of Leaflet's: they would leave empty tab stops on a still map.
    const map = L.map(box.current!, {
      center: centre,
      zoom: 17,
      scrollWheelZoom: false,
      keyboard: false,
    })
    L.tileLayer(template.current, { maxZoom: 19, attribution: CREDIT }).addTo(map)
    const marker = L.marker(centre, { icon: ICON, draggable: true, keyboard: false }).addTo(map)
    parts.current = { map, marker }
    // The last arrow's place, told once the keys rest. A drag or a tap after it is the newer one.
    let settle: ReturnType<typeof setTimeout> | undefined
    marker.on('dragstart', () => clearTimeout(settle))
    marker.on('dragend', () => moved(marker.getLatLng()))
    map.on('click', ({ latlng }) => {
      if (!marker.dragging?.enabled()) return
      clearTimeout(settle)
      marker.setLatLng(latlng)
      moved(latlng)
    })
    function arrow(event: KeyboardEvent) {
      const step = ARROWS[event.key]
      if (!step || !marker.dragging?.enabled()) return
      event.preventDefault()
      event.stopPropagation()
      const metres = event.shiftKey ? STEP_M * 10 : STEP_M
      const at = marker.getLatLng()
      const next = L.latLng(
        at.lat + (step[0] * metres) / METRES_PER_DEGREE,
        at.lng + (step[1] * metres) / (METRES_PER_DEGREE * Math.cos((at.lat * Math.PI) / 180))
      )
      marker.setLatLng(next)
      map.panTo(next, { animate: false })
      clearTimeout(settle)
      settle = setTimeout(() => moved(next), SETTLE_MS)
    }
    const element = marker.getElement()
    element?.addEventListener('keydown', arrow)
    return () => {
      clearTimeout(settle)
      element?.removeEventListener('keydown', arrow)
      map.remove()
      parts.current = null
    }
  }, [])

  useEffect(() => {
    if (!parts.current) return
    const { map, marker } = parts.current
    const gestures = [map.dragging, map.touchZoom, map.doubleClickZoom, map.boxZoom]
    for (const gesture of gestures) {
      if (moving) gesture.enable()
      else gesture.disable()
    }
    const element = marker.getElement()
    if (moving) {
      marker.dragging?.enable()
      element?.setAttribute('tabindex', '0')
      element?.setAttribute('role', 'button')
      element?.setAttribute('aria-label', t('account.addresses.form.location_pin'))
      element?.focus()
    } else {
      marker.dragging?.disable()
      for (const attribute of ['tabindex', 'role', 'aria-label']) {
        element?.removeAttribute(attribute)
      }
    }
  }, [moving])

  useEffect(() => {
    if (!parts.current) return
    const at = L.latLng(pin.latitude, pin.longitude)
    parts.current.marker.setLatLng(at)
    parts.current.map.panTo(at, { animate: false })
  }, [pin.latitude, pin.longitude])

  return (
    // `isolate`: the map's own layers stay under the page's header and bars.
    <div
      ref={box}
      role="region"
      aria-label={t('account.addresses.form.location_map')}
      className="relative isolate h-44 w-full overflow-hidden rounded-lg border"
    />
  )
}
