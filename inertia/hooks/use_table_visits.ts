import { useCallback, useEffect, useRef, useState, type RefCallback } from 'react'
import { router, usePage } from '@inertiajs/react'
import { createAskedState, type VisitEnd } from '@shared/ui/asked_state'
import { createReloadQueue, type ReloadQueue } from '@shared/ui/reload_queue'
import { tableHref, type TableQuery } from '@shared/ui/table_state'
import { announce } from '~/lib/announce'
import { listPlaces } from '~/lib/list_places'

/*
 * How a data table asks the server for other rows (docs/08 §4.3 `DataTable`, §7.2; 06 §6.2, §6.3):
 * the address is the state, with the operation's own parameter names, and every control goes
 * through here, so they all keep the same rules.
 *
 * - `change(update)` is a filter, a tab, a search, a sort or a page size. It builds on the filters
 *   last asked for (`createAskedState`); it drops the cursor, since a cursor belongs to its own
 *   filters (06 §6.2); and it replaces the history entry, so Back leaves the list instead of
 *   undoing each filter. `dropped` runs when the member went elsewhere before it landed. A control
 *   that goes with the answer (the page sizes of a list grown short) gives its focus to the table.
 * - `turn(cursor)` is Previous or Next, or the first page for null. It adds a history entry, so
 *   Back returns to the page before with its rows and its place, and it moves focus to the table's
 *   region, because the button that was pressed may be gone on the page that comes.
 * - `restart()` shows the first page in place, after a change made on the page whose row is there: the
 *   newest entry of a history. It replaces the history entry and moves neither focus nor scroll.
 * - `reload(then)` reads the rows again after a change made on the page. Inertia lands the answer
 *   of such a background read on whatever filters the page has by then, which would show the old
 *   rows under the new ones; so it goes through the reload queue (`shared/ui/reload_queue.ts`,
 *   T-UI-071): a visit of the member's own cancels it, and it is made again when that has ended.
 *   `then` runs once it has landed, and not after a visit cancelled it: the member is elsewhere.
 * - Its address is kept for the way back from a row's page (`BackToList`). Reached by Back, the list
 *   shows what it did when it was left, so it reads its rows again once it stands at its old place
 *   (`afterStep`): an order accepted meanwhile must not wait there still.
 * - `busy` is true while a visit of the member's own to this list runs.
 *
 * The new count is announced politely after a change (08 §7.4): `shown` says it from the new props.
 */
export type TableVisits<S> = {
  busy: boolean
  // The address of the list with `update` over the filters shown, for a control that is a link.
  href: (update: (state: S) => S) => string
  change: (update: (state: S) => S, dropped?: () => void) => void
  turn: (cursor: string | null) => void
  restart: () => void
  reload: (then?: () => void) => void
  // The search, tabs and filters: where focus goes when the control that had it goes with its filter.
  controls: RefCallback<HTMLElement>
  // The table's own region.
  region: RefCallback<HTMLElement>
  toControls: () => void
}

// The list whose pages were turned last. Back between them makes the page again (Inertia keeps no
// state across history), and focus would fall to the document; it goes to the table, as on a turn.
const lastTurned: { path: string | null } = { path: null }

type PageProps = ReturnType<typeof usePage>['props']

export function useTableVisits<S>({
  path,
  state,
  query,
  only,
  shown,
}: {
  path: string
  // The filters the server read from the address: the page's own prop, new when a filter changed (Inertia keeps an equal prop).
  state: S
  query: (state: S) => TableQuery
  // The props a change reads again.
  only: string[]
  shown: (props: PageProps) => string
}): TableVisits<S> {
  const [busy, setBusy] = useState(false)
  const { url } = usePage()
  useEffect(() => {
    listPlaces.shows(path, url)
    return () => listPlaces.leaves(path)
  }, [path, url])
  const controlsElement = useRef<HTMLElement>(null)
  const regionElement = useRef<HTMLElement>(null)
  const controls = useCallback((element: HTMLElement | null) => {
    controlsElement.current = element
  }, [])
  const region = useCallback((element: HTMLElement | null) => {
    regionElement.current = element
  }, [])
  useEffect(() => {
    if (lastTurned.path === path && document.activeElement === document.body) {
      regionElement.current?.focus({ preventScroll: true })
    }
  }, [path])

  // One page has one path and one query, so what the first render gives it holds for its life.
  const [asked] = useState(() => createAskedState(state, (next: S) => tableHref(path, query(next))))
  // Whether something had focus when the last change was asked for: a mouse press in Safari gives
  // none, and then there is none to hand on.
  const hadFocus = useRef(false)
  useEffect(() => {
    asked.shows(state)
    if (!hadFocus.current) return
    hadFocus.current = false
    if (document.activeElement !== document.body) return
    const place = regionElement.current ?? controlsElement.current
    // A shop without an order has neither.
    const heading = document.querySelector<HTMLElement>('#main h1')
    ;(place ?? heading)?.focus({ preventScroll: true })
  }, [asked, state])

  // Made in an effect, so nothing reads a ref while the page renders, and stopped with the page.
  const queue = useRef<ReloadQueue | null>(null)
  const after = useRef<(() => void)[]>([])
  useEffect(() => {
    const made = createReloadQueue({
      reload: (done) => {
        const told = after.current.splice(0)
        let landed = false
        let cancel = () => {}
        router.reload({
          onCancelToken: (token) => {
            cancel = () => token.cancel()
          },
          onSuccess: () => {
            landed = true
          },
          onFinish: () => {
            if (landed) for (const then of told) then()
            done()
          },
        })
        return () => cancel()
      },
    })
    queue.current = made
    const offStep = listPlaces.afterStep(() => made.ask())
    const offStart = router.on('start', (event) => {
      const { visit } = event.detail
      if (visit.async) return
      made.hold()
      if (visit.url.pathname === window.location.pathname) setBusy(true)
    })
    const offFinish = router.on('finish', (event) => {
      if (event.detail.visit.async) return
      setBusy(false)
      made.release()
    })
    return () => {
      offStep()
      offStart()
      offFinish()
      made.stop()
      queue.current = null
    }
  }, [])

  return {
    busy,
    controls,
    region,
    href: (update) => tableHref(path, query(update(state))),
    change(update, dropped) {
      const ask = (href: string, ended: (how: VisitEnd) => void) => {
        let how: VisitEnd = 'failed'
        hadFocus.current = document.activeElement !== document.body
        router.get(
          href,
          {},
          {
            preserveState: true,
            preserveScroll: true,
            replace: true,
            only,
            onSuccess: (page) => {
              how = 'landed'
              announce(shown(page.props))
            },
            onCancel: () => {
              how = 'cancelled'
            },
            onFinish: () => ended(how),
          }
        )
      }
      asked.change(update, ask, dropped)
    },
    turn(cursor) {
      const kept = query(state)
      lastTurned.path = path
      router.get(
        tableHref(path, cursor === null ? kept : { ...kept, cursor }),
        {},
        {
          preserveState: true,
          only,
          onSuccess: (page) => {
            regionElement.current?.focus({ preventScroll: true })
            announce(shown(page.props))
          },
        }
      )
    },
    restart() {
      router.get(
        tableHref(path, query(state)),
        {},
        { preserveState: true, preserveScroll: true, replace: true, only }
      )
    },
    reload(then) {
      if (then) after.current.push(then)
      queue.current?.ask()
    },
    toControls: () => controlsElement.current?.focus({ preventScroll: true }),
  }
}
