import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from '@japa/runner'
import { BACK_WAIT_MS, LATE_MS, createBackGuard } from '#shared/ui/back_guard'

/*
 * T-UI-074 (docs/09 §13.12 rule 10; chat part C2): the back guard that lets an overlay, the chat
 * window, hold Back so that Inertia never hears of it and never remounts the page. The rules of
 * `shared/ui/back_guard.ts` against a history, a URL and a clock the test drives by hand, and one
 * check of the entry file: the guard's listener is added before `createInertiaApp`, since the
 * browser runs the listeners of `window` in the order they were added and Inertia adds its own
 * when the app starts, so the order is the whole fix. That the browser then stops Inertia is
 * checked in a browser, on the checkout's delivery form.
 */

const PAGE = 'https://shop.test/checkout'

// A history that records what it was asked, a URL that moves, and a clock of milliseconds.
function harness() {
  const log: string[] = []
  let href = PAGE
  let now = 0
  const timers: { at: number; run: () => void; cancelled: boolean }[] = []
  const guard = createBackGuard({
    push: () => log.push('push'),
    back: () => log.push('back'),
    href: () => href,
    later: (run, delayMs) => {
      const timer = { at: now + delayMs, run, cancelled: false }
      timers.push(timer)
      return () => {
        timer.cancelled = true
      }
    },
  })
  return {
    guard,
    log,
    moveTo(next: string) {
      href = next
    },
    // Time passes: every timer that comes due runs, in order, unless it was cancelled.
    elapse(ms: number) {
      const until = now + ms
      const nextDue = () =>
        timers
          .filter((timer) => !timer.cancelled && timer.at <= until)
          .sort((a, b) => a.at - b.at)[0]
      for (let due = nextDue(); due; due = nextDue()) {
        due.cancelled = true
        now = due.at
        due.run()
      }
      now = until
    },
  }
}

// A callback that counts its calls.
function counter() {
  const calls = { n: 0 }
  return {
    calls,
    run: () => {
      calls.n += 1
    },
  }
}

test.group('T-UI-074 nothing held', () => {
  test('T-UI-074 nothing is stopped, nothing is asked of the history', ({ assert }) => {
    const { guard, log } = harness()
    assert.isFalse(guard.popstate(), 'a Back with nothing held goes through to Inertia')
    guard.visited('https://shop.test/cart')
    assert.deepEqual(log, [])
  })
})

test.group('T-UI-074 Back while held', () => {
  test('T-UI-074 it closes once and is stopped, and the next Back is a real one', ({ assert }) => {
    const { guard, log } = harness()
    const closed = counter()
    assert.isNotNull(guard.hold(closed.run))
    assert.deepEqual(log, ['push'])
    assert.isTrue(guard.popstate(), 'the event does not reach Inertia')
    assert.equal(closed.calls.n, 1)
    assert.isFalse(guard.popstate(), 'a second Back goes through')
    assert.equal(closed.calls.n, 1)
    assert.deepEqual(log, ['push'], 'Back asked nothing more of the history')
  })

  test('T-UI-074 a jump of several entries closes it and lets the event through', ({ assert }) => {
    const { guard, moveTo } = harness()
    const closed = counter()
    guard.hold(closed.run)
    moveTo('https://shop.test/cart')
    assert.isFalse(guard.popstate(), 'Inertia must restore the page the URL names')
    assert.equal(closed.calls.n, 1)
    assert.isFalse(guard.popstate())
  })
})

test.group('T-UI-074 release', () => {
  test('T-UI-074 it goes back once and runs what follows once the event came', ({ assert }) => {
    const { guard, log, elapse } = harness()
    const closed = counter()
    const done = counter()
    const hold = guard.hold(closed.run)
    hold?.release(done.run)
    assert.deepEqual(log, ['push', 'back'])
    assert.equal(done.calls.n, 0, 'not before the entry is gone')
    assert.isTrue(guard.popstate())
    assert.equal(done.calls.n, 1)
    assert.equal(closed.calls.n, 0, 'the holder closed it itself, so nobody is told')
    // The wait is over for good: nothing runs a second time, and the next Back is real.
    elapse(BACK_WAIT_MS + LATE_MS + 1)
    assert.equal(done.calls.n, 1)
    assert.isFalse(guard.popstate())
  })

  test('T-UI-074 a release with nothing to run after is fine', ({ assert }) => {
    const { guard, log } = harness()
    const hold = guard.hold(() => {})
    hold?.release()
    assert.isTrue(guard.popstate())
    assert.deepEqual(log, ['push', 'back'])
  })

  test('T-UI-074 an event that arrives late is still stopped, once', ({ assert }) => {
    const { guard, elapse } = harness()
    const done = counter()
    guard.hold(() => {})?.release(done.run)
    elapse(BACK_WAIT_MS)
    assert.equal(done.calls.n, 1, 'the window was closed without waiting longer')
    assert.isTrue(guard.popstate(), 'the late event of that history.back()')
    assert.equal(done.calls.n, 1, 'and what follows does not run again')
    assert.isFalse(guard.popstate(), 'it was swallowed once')
  })

  test('T-UI-074 an event that never comes: the window closes, and a later real Back goes through', ({
    assert,
  }) => {
    const { guard, elapse } = harness()
    const done = counter()
    guard.hold(() => {})?.release(done.run)
    elapse(BACK_WAIT_MS)
    assert.equal(done.calls.n, 1)
    elapse(LATE_MS)
    assert.isFalse(guard.popstate(), 'a Back long after it is the person pressing Back')
    assert.equal(done.calls.n, 1)
  })

  test('T-UI-074 a jump while the entry is going lets the event through, and what follows still runs', ({
    assert,
  }) => {
    const { guard, moveTo } = harness()
    const done = counter()
    guard.hold(() => {})?.release(done.run)
    moveTo('https://shop.test/cart')
    assert.isFalse(guard.popstate())
    assert.equal(done.calls.n, 1)
  })

  test('T-UI-074 a second release while closing runs both, once each, in order', ({ assert }) => {
    const { guard, log } = harness()
    const order: string[] = []
    const hold = guard.hold(() => {})
    hold?.release(() => order.push('escape'))
    hold?.release(() => order.push('link'))
    assert.deepEqual(log, ['push', 'back'], 'one history.back()')
    guard.popstate()
    assert.deepEqual(order, ['escape', 'link'])
  })

  test('T-UI-074 the handle of a hold that is over runs what follows at once and asks nothing', ({
    assert,
  }) => {
    const { guard, log } = harness()
    const hold = guard.hold(() => {})
    guard.popstate()
    const done = counter()
    hold?.release(done.run)
    assert.equal(done.calls.n, 1)
    assert.deepEqual(log, ['push'])
  })
})

test.group('T-UI-074 the holder is gone', () => {
  test('T-UI-074 unmounting while held drops the entry, tells nobody, and the event is stopped', ({
    assert,
  }) => {
    const { guard, log } = harness()
    const closed = counter()
    guard.hold(closed.run)?.abandon()
    assert.deepEqual(log, ['push', 'back'])
    assert.isTrue(guard.popstate(), 'Inertia must not remount the page for it')
    assert.equal(closed.calls.n, 0)
    assert.isFalse(guard.popstate())
  })

  test('T-UI-074 once the URL has moved on, nothing is gone back from', ({ assert }) => {
    const { guard, log, moveTo } = harness()
    const hold = guard.hold(() => {})
    moveTo('https://shop.test/checkout/review')
    hold?.abandon()
    assert.deepEqual(log, ['push'], 'a back() now would undo the visit')
    assert.isFalse(guard.popstate())
  })

  test('T-UI-074 the handle of a hold that is over, or that was never one, does nothing', ({
    assert,
  }) => {
    const { guard, log } = harness()
    const first = guard.hold(() => {})
    guard.popstate()
    const second = guard.hold(() => {})
    first?.abandon()
    assert.deepEqual(log, ['push', 'push'], 'the old handle did not drop the new entry')
    assert.isTrue(guard.popstate(), 'the new hold is still held')
    assert.isNotNull(second)
  })
})

test.group('T-UI-074 one entry', () => {
  test('T-UI-074 a second hold while held pushes nothing', ({ assert }) => {
    const { guard, log } = harness()
    assert.isNotNull(guard.hold(() => {}))
    assert.isNull(guard.hold(() => {}))
    assert.deepEqual(log, ['push'])
  })

  test('T-UI-074 nor while the entry is going; afterwards it can be held again', ({ assert }) => {
    const { guard, log } = harness()
    guard.hold(() => {})?.release()
    assert.isNull(guard.hold(() => {}))
    guard.popstate()
    assert.isNotNull(guard.hold(() => {}))
    assert.deepEqual(log, ['push', 'back', 'push'])
  })

  test('T-UI-074 a window opened while the late event of the last one is awaited forgets it', ({
    assert,
  }) => {
    const { guard, elapse } = harness()
    guard.hold(() => {})?.release()
    elapse(BACK_WAIT_MS)
    const closed = counter()
    assert.isNotNull(guard.hold(closed.run))
    elapse(LATE_MS)
    assert.isTrue(guard.popstate(), 'a Back now is the new window')
    assert.equal(closed.calls.n, 1)
  })
})

test.group('T-UI-074 a visit that something else starts', () => {
  test('T-UI-074 to another URL: the window closes, the guard lets go, the history is left alone', ({
    assert,
  }) => {
    const { guard, log } = harness()
    const closed = counter()
    guard.hold(closed.run)
    guard.visited('https://shop.test/cart')
    assert.equal(closed.calls.n, 1)
    assert.deepEqual(log, ['push'])
    assert.isFalse(guard.popstate(), 'it holds nothing now')
  })

  test('T-UI-074 to the same URL (a reload of the page) changes nothing', ({ assert }) => {
    const { guard } = harness()
    const closed = counter()
    guard.hold(closed.run)
    guard.visited(PAGE)
    assert.equal(closed.calls.n, 0)
    assert.isTrue(guard.popstate(), 'still held')
  })

  test('T-UI-074 the visit a link starts after the entry is dropped finds the guard idle', ({
    assert,
  }) => {
    const { guard } = harness()
    const closed = counter()
    const visit = counter()
    guard.hold(closed.run)?.release(() => {
      guard.visited('https://shop.test/products/x')
      visit.run()
    })
    guard.popstate()
    assert.equal(visit.calls.n, 1)
    assert.equal(closed.calls.n, 0)
  })
})

test.group('T-UI-074 the entry file', () => {
  const root = process.cwd()
  const read = (path: string) => readFileSync(join(root, path), 'utf8')

  test('T-UI-074 the guard is installed at the top level before createInertiaApp', ({ assert }) => {
    const source = read('inertia/app.tsx')
    const install = source.search(/^installBackGuard\(\)/m)
    const create = source.search(/^createInertiaApp\(/m)
    assert.isAtLeast(install, 0, 'inertia/app.tsx calls installBackGuard() at the top level')
    assert.isAtLeast(create, 0)
    assert.isBelow(install, create, 'its listener must be added before Inertia adds its own')
    assert.match(source, /import \{ installBackGuard \} from '~\/lib\/back_guard'/)
  })

  test('T-UI-074 the server entry does not install it, and the browser module adds one listener, never removed', ({
    assert,
  }) => {
    assert.notMatch(read('inertia/ssr.tsx'), /back_guard|installBackGuard/)
    const lib = read('inertia/lib/back_guard.ts')
    assert.equal(lib.match(/addEventListener\(/g)?.length, 1)
    assert.notMatch(lib, /removeEventListener/)
    // In the capture phase, for browsers that order a window's listeners by phase.
    assert.match(lib, /,\s*true\s*\)/)
    // It has no chat code in it, and no import beyond the controller.
    assert.deepEqual(lib.match(/^import .*$/gm), [
      "import { createBackGuard } from '@shared/ui/back_guard'",
    ])
  })
})
