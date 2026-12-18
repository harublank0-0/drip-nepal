import { test } from '@japa/runner'
import { createListRefresh } from '#shared/ui/list_refresh'

/*
 * T-UI-071, when the customer's Messages page reads its list again (docs/09 §13.12 rule 1;
 * docs/08 §2.4; chat part C2): `createListRefresh` of `shared/ui/list_refresh.ts` against a reload
 * the test ends by hand, with no browser. The page follows no live channel: it reads when its tab
 * is shown again and when the chat window closes, and only then.
 *
 * - The tab shown again reads once, unless a chat window is open: that window follows its own
 *   conversation, and its close reads the list.
 * - A window opening reads nothing; its closing reads, however the tab was shown meanwhile.
 * - Reads never overlap: asked while one runs, any number make exactly one more after it, and
 *   not while a window is open.
 * - A read that ends twice counts once.
 * - A stopped refresher (the page left) reads nothing, and a read still running starts no other
 *   when it ends; started again, as React's StrictMode does between its two mounts, it works.
 */

// A refresher over a reload that stays open until the test ends it.
function harness() {
  const open: (() => void)[] = []
  let reads = 0
  const refresh = createListRefresh({
    reload: (done) => {
      reads += 1
      open.push(done)
    },
  })
  return {
    refresh,
    reads: () => reads,
    running: () => open.length,
    // Ends the oldest read that is still running.
    end() {
      const done = open.shift()
      if (!done) throw new Error('no read is running')
      done()
    },
  }
}

test.group('T-UI-071 when the Messages page reads its list again', () => {
  test('T-UI-071 nothing is read until the tab is shown or a window closes', ({ assert }) => {
    const { refresh, reads } = harness()
    assert.equal(reads(), 0)
    refresh.windowChanged(true)
    assert.equal(reads(), 0, 'a window opening reads nothing')
  })

  test('T-UI-071 the tab shown again reads once', ({ assert }) => {
    const { refresh, reads, end } = harness()
    refresh.shown()
    assert.equal(reads(), 1)
    end()
    refresh.shown()
    assert.equal(reads(), 2)
  })

  test('T-UI-071 a window closing reads the list', ({ assert }) => {
    const { refresh, reads } = harness()
    refresh.windowChanged(true)
    refresh.windowChanged(false)
    assert.equal(reads(), 1)
  })

  test('T-UI-071 the tab shown again while a window is open reads nothing, and the close reads', ({
    assert,
  }) => {
    const { refresh, reads } = harness()
    refresh.windowChanged(true)
    refresh.shown()
    refresh.shown()
    assert.equal(reads(), 0, 'the window follows its own conversation')
    refresh.windowChanged(false)
    assert.equal(reads(), 1, 'the close reads once')
  })

  test('T-UI-071 reads never overlap: any number asked for while one runs make one more after it', ({
    assert,
  }) => {
    const { refresh, reads, running, end } = harness()
    refresh.shown()
    refresh.shown()
    refresh.windowChanged(true)
    refresh.windowChanged(false)
    refresh.shown()
    assert.equal(reads(), 1)
    assert.equal(running(), 1, 'one read at a time')
    end()
    assert.equal(reads(), 2, 'exactly one more')
    assert.equal(running(), 1)
    end()
    assert.equal(reads(), 2)
    assert.equal(running(), 0)
  })

  test('T-UI-071 a read asked for while one runs waits for a window that opened meanwhile, and its close reads', ({
    assert,
  }) => {
    const { refresh, reads, running, end } = harness()
    refresh.shown()
    refresh.shown()
    refresh.windowChanged(true)
    end()
    assert.equal(reads(), 1, 'not while the window is open')
    assert.equal(running(), 0)
    refresh.windowChanged(false)
    assert.equal(reads(), 2)
    end()
    // The wait is not remembered past the read it was for.
    refresh.shown()
    assert.equal(reads(), 3)
    end()
    assert.equal(reads(), 3)
  })

  test('T-UI-071 a read that ends twice counts once', ({ assert }) => {
    const done: (() => void)[] = []
    let reads = 0
    const refresh = createListRefresh({
      reload: (end) => {
        reads += 1
        done.push(end)
      },
    })
    refresh.shown()
    refresh.shown()
    done[0]()
    done[0]()
    assert.equal(reads, 2, 'one more read for the one that was asked for')
    refresh.shown()
    assert.equal(reads, 2, 'and it runs, so a new request waits')
  })

  test('T-UI-071 a read that ends at once frees the next one', ({ assert }) => {
    let reads = 0
    const refresh = createListRefresh({
      reload: (done) => {
        reads += 1
        done()
      },
    })
    refresh.shown()
    refresh.shown()
    assert.equal(reads, 2)
  })

  test('T-UI-071 a stopped refresher reads nothing, and the read that is running starts no other', ({
    assert,
  }) => {
    const { refresh, reads, running, end } = harness()
    refresh.shown()
    refresh.shown()
    refresh.stop()
    end()
    assert.equal(reads(), 1, 'the read queued behind the running one never starts')
    refresh.shown()
    refresh.windowChanged(true)
    refresh.windowChanged(false)
    assert.equal(reads(), 1, 'nothing is asked of a page that is gone')
    assert.equal(running(), 0)
  })

  test('T-UI-071 started again after a stop it works, as React’s double mount needs', ({
    assert,
  }) => {
    const { refresh, reads, end } = harness()
    // Mount, cleanup, mount: the effect starts, stops and starts.
    refresh.start()
    refresh.stop()
    refresh.start()
    refresh.shown()
    assert.equal(reads(), 1)
    end()
    refresh.windowChanged(true)
    refresh.windowChanged(false)
    assert.equal(reads(), 2)
  })

  test('T-UI-071 a stop forgets the read that was waiting, and a restart does not run it', ({
    assert,
  }) => {
    const { refresh, reads, end } = harness()
    refresh.shown()
    refresh.shown()
    refresh.stop()
    refresh.start()
    end()
    assert.equal(reads(), 1, 'what was waiting belonged to the page that went away')
    refresh.shown()
    assert.equal(reads(), 2)
  })
})
