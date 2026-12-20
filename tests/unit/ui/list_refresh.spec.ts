import { test } from '@japa/runner'
import { createListRefresh, freshAfter, type ListRead } from '#shared/ui/list_refresh'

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
 * - The guest's Messages page (chat part C3) asks for a read and waits for it: `read()` settles with
 *   the first read that started after the call, never with one that was already running, and with
 *   null when that read failed; any number asked for while one runs make one more; an open window
 *   does not hold it back; a stop settles it with null. `onRead` hears each read as it ends, and
 *   `freshAfter` says that only a read after a mark that succeeded may show the chats again.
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

// A refresher whose reads the test ends by hand, each with what it brought.
function resulting() {
  const open: ((result?: string[] | null) => void)[] = []
  const refresh = createListRefresh<string[]>({ reload: (done) => open.push(done) })
  return {
    refresh,
    running: () => open.length,
    // Ends the oldest read that is still running.
    end(result?: string[] | null) {
      const done = open.shift()
      if (!done) throw new Error('no read is running')
      done(result)
    },
  }
}

// Whether a promise has not settled yet, after the microtasks that its settling would take.
async function pending(answer: Promise<unknown>) {
  let settled = false
  void answer.then(() => {
    settled = true
  })
  await Promise.resolve()
  await Promise.resolve()
  return !settled
}

test.group('T-UI-071 a read that a page waits for', () => {
  test('T-UI-071 read() starts a read and settles with what it brought, or null when it brought none', async ({
    assert,
  }) => {
    const { refresh, end } = resulting()
    const answer = refresh.read()
    assert.equal(refresh.reads(), 1)
    end(['a'])
    assert.deepEqual(await answer, ['a'])

    const failed = refresh.read()
    end(null)
    assert.isNull(await failed)
    const empty = refresh.read()
    end()
    assert.isNull(await empty, 'a read that ends with nothing brought none')
    assert.equal(refresh.reads(), 3)
  })

  test('T-UI-071 a read that was already running does not answer for the call: the first one that started after it does', async ({
    assert,
  }) => {
    const { refresh, running, end } = resulting()
    refresh.shown()
    const answer = refresh.read()
    assert.equal(running(), 1, 'one at a time')
    end(['older'])
    assert.isTrue(await pending(answer), 'the older read does not settle it')
    assert.equal(refresh.reads(), 2, 'one more read was made for it')
    end(['newer'])
    assert.deepEqual(await answer, ['newer'])
    assert.equal(running(), 0)
  })

  test('T-UI-071 any number asked for while a read runs settle with the one more read, and make only that one', async ({
    assert,
  }) => {
    const { refresh, running, end } = resulting()
    refresh.shown()
    const first = refresh.read()
    const second = refresh.read()
    end(['older'])
    assert.equal(refresh.reads(), 2)
    assert.equal(running(), 1)
    end(['newer'])
    assert.deepEqual(await Promise.all([first, second]), [['newer'], ['newer']])
    assert.equal(refresh.reads(), 2)
  })

  test('T-UI-071 an open window does not hold a waited-for read back, though it holds back the tab shown again', async ({
    assert,
  }) => {
    const { refresh, running, end } = resulting()
    refresh.windowChanged(true)
    refresh.shown()
    assert.equal(refresh.reads(), 0, 'the window follows its own conversation')
    const answer = refresh.read()
    assert.equal(refresh.reads(), 1)
    end(['a'])
    assert.deepEqual(await answer, ['a'])

    // Asked while a read runs, with a window open: the one more read still comes, and no other.
    refresh.windowChanged(false)
    refresh.windowChanged(true)
    assert.equal(running(), 1)
    const queued = refresh.read()
    end(['b'])
    assert.equal(refresh.reads(), 3, 'one more read for the waiting call')
    end(['c'])
    assert.deepEqual(await queued, ['c'])
    assert.equal(refresh.reads(), 3)
  })

  test('T-UI-071 a stopped refresher settles the calls that wait with null, and answers a new one with null', async ({
    assert,
  }) => {
    const { refresh, end } = resulting()
    refresh.shown()
    const waiting = refresh.read()
    refresh.stop()
    assert.isNull(await waiting)
    end(['late'])
    assert.equal(refresh.reads(), 1, 'the read that was waiting never starts')
    assert.isNull(await refresh.read())
    assert.equal(refresh.reads(), 1)
    refresh.start()
    const again = refresh.read()
    end(['back'])
    assert.deepEqual(await again, ['back'])
  })

  test('T-UI-071 onRead hears each read as it ends, with its number and what it brought, until it is unsubscribed', ({
    assert,
  }) => {
    const { refresh, end } = resulting()
    const heard: ListRead<string[]>[] = []
    const stop = refresh.onRead((read) => heard.push(read))
    refresh.shown()
    end(['a'])
    refresh.windowChanged(false)
    end(null)
    stop()
    refresh.shown()
    end(['c'])
    assert.deepEqual(heard, [
      { number: 1, result: ['a'] },
      { number: 2, result: null },
    ])
  })

  test('T-UI-071 a page that forgot its chats at a close trusts only a read that started after it and succeeded', async ({
    assert,
  }) => {
    const { refresh, end } = resulting()
    const heard: ListRead<string[]>[] = []
    refresh.onRead((read) => heard.push(read))
    // A read is running when the close is answered: the mark is the number of reads that have started.
    refresh.shown()
    const mark = refresh.reads()
    const after = refresh.read()
    // The older read answers after the close, and still brings the chats that the close has just ended.
    end(['old chat'])
    assert.isFalse(freshAfter(mark, heard[0]), 'a read that started before the close')
    // The read after the close fails: the page stays forgotten.
    end(null)
    assert.isNull(await after)
    assert.isFalse(freshAfter(mark, heard[1]), 'a read that failed')
    // The next one, started after the close, succeeds, and an empty list is a success.
    refresh.shown()
    end([])
    assert.isTrue(freshAfter(mark, heard[2]), 'a later read that succeeded')
    assert.isFalse(freshAfter(mark, { number: mark, result: [] }))
    assert.isFalse(freshAfter(mark, { number: mark + 1, result: null }))
  })
})
