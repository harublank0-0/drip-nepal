import { test } from '@japa/runner'
import { createReloadQueue } from '#shared/ui/reload_queue'

/*
 * T-UI-071, when the seller layout reads again (docs/09 §13.12 rules 1, 7 and 8; docs/08 §2.5
 * "Messages in the seller area"; chat part C2): `createReloadQueue` of `shared/ui/reload_queue.ts`
 * against a reload the test ends by hand, with no browser. The layout asks for a read on every
 * signal and every reconnect.
 *
 * - Reads never overlap: asked while one runs, any number make exactly one more after it.
 * - A read that ends twice counts once, and one that ends at once frees the next.
 * - A visit the member started holds the reads: nothing starts while it lasts, a read on its way is
 *   cancelled and owed again, and the one read that is owed runs after the visit, once the cancelled
 *   read has ended, so an old answer never lands on the page the visit has just shown.
 * - A stopped queue (the layout left) reads nothing, cancels the read it has and starts no other
 *   when it ends; started again, as React's StrictMode does between its two mounts, it works, and
 *   what was asked while it was stopped is not owed.
 */

// A queue over a reload that stays open until the test ends it; a cancel is only recorded.
function harness() {
  const open: { done: () => void; id: number }[] = []
  const cancelled: number[] = []
  let reads = 0
  const queue = createReloadQueue({
    reload: (done) => {
      reads += 1
      const id = reads
      open.push({ done, id })
      return () => {
        cancelled.push(id)
      }
    },
  })
  return {
    queue,
    reads: () => reads,
    running: () => open.length,
    cancelled: () => [...cancelled],
    // Ends the oldest read that is still running.
    end() {
      const read = open.shift()
      if (!read) throw new Error('no read is running')
      read.done()
    },
    // The `done` of the oldest read, to end it more than once.
    doneOfOldest: () => {
      if (open.length === 0) throw new Error('no read is running')
      return open[0].done
    },
  }
}

test.group('T-UI-071 when the seller layout reads again', () => {
  test('T-UI-071 nothing is read until it is asked', ({ assert }) => {
    const { queue, reads } = harness()
    assert.equal(reads(), 0)
    queue.ask()
    assert.equal(reads(), 1)
  })

  test('T-UI-071 reads never overlap: any number asked while one runs make exactly one more', ({
    assert,
  }) => {
    const { queue, reads, running, end } = harness()
    queue.ask()
    queue.ask()
    queue.ask()
    queue.ask()
    assert.equal(reads(), 1)
    assert.equal(running(), 1)
    end()
    assert.equal(reads(), 2)
    end()
    assert.equal(reads(), 2, 'nothing was asked after the second read began')
    queue.ask()
    assert.equal(reads(), 3)
  })

  test('T-UI-071 a read that ends twice counts once', ({ assert }) => {
    const { queue, reads, doneOfOldest } = harness()
    queue.ask()
    queue.ask()
    const done = doneOfOldest()
    done()
    done()
    assert.equal(reads(), 2)
  })

  test('T-UI-071 a read that ends at once frees the next', ({ assert }) => {
    let reads = 0
    const queue = createReloadQueue({
      reload: (done) => {
        reads += 1
        done()
        return () => {}
      },
    })
    queue.ask()
    queue.ask()
    assert.equal(reads, 2)
  })
})

test.group('T-UI-071 a visit the member started', () => {
  test('T-UI-071 nothing starts while it lasts, and what was asked meanwhile is one read after it', ({
    assert,
  }) => {
    const { queue, reads, running, end } = harness()
    queue.hold()
    queue.ask()
    queue.ask()
    assert.equal(reads(), 0)
    queue.release()
    assert.equal(reads(), 1)
    end()
    assert.equal(reads(), 1)
    assert.equal(running(), 0)
  })

  test('T-UI-071 a read on its way is cancelled and owed again after the visit', ({ assert }) => {
    const { queue, reads, cancelled, end } = harness()
    queue.ask()
    queue.hold()
    assert.deepEqual(cancelled(), [1])
    // The cancelled read ends; the visit is still running, so nothing starts yet.
    end()
    assert.equal(reads(), 1)
    queue.release()
    assert.equal(reads(), 2)
  })

  test('T-UI-071 a visit that ends before the cancelled read has ended waits for it', ({
    assert,
  }) => {
    const { queue, reads, end } = harness()
    queue.ask()
    queue.hold()
    queue.release()
    assert.equal(reads(), 1, 'the cancelled read has not ended, so reads would overlap')
    end()
    assert.equal(reads(), 2)
  })

  test('T-UI-071 a visit with nothing running or asked reads nothing', ({ assert }) => {
    const { queue, reads, cancelled } = harness()
    queue.hold()
    queue.release()
    assert.equal(reads(), 0)
    assert.deepEqual(cancelled(), [])
  })
})

test.group('T-UI-071 a layout that is going away', () => {
  test('T-UI-071 stop reads nothing more, cancels the read it has and starts no other', ({
    assert,
  }) => {
    const { queue, reads, cancelled, end } = harness()
    queue.ask()
    queue.ask()
    queue.stop()
    assert.deepEqual(cancelled(), [1])
    end()
    assert.equal(reads(), 1)
    queue.ask()
    assert.equal(reads(), 1)
  })

  test('T-UI-071 started again it reads, and what was asked while it was stopped is not owed', ({
    assert,
  }) => {
    const { queue, reads, end } = harness()
    queue.stop()
    queue.ask()
    queue.start()
    // A visit that ends now owes nothing either.
    queue.hold()
    queue.release()
    assert.equal(reads(), 0)
    queue.ask()
    assert.equal(reads(), 1)
    end()
  })
})
