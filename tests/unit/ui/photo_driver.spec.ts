import { test } from '@japa/runner'
import {
  POLL_EVERY_MS,
  POLL_FOR_MS,
  PUT_STALL_MS,
  type PhotoAnswer,
  type PhotoReason,
  type PhotoStatusName,
} from '#shared/ui/chat_photos'
import type { HeldPhoto } from '#shared/ui/guest_chat'
import {
  STALL_CHECK_MS,
  createPhotoDriver,
  type PhotoCalls,
  type PhotoResult,
  type PhotoSay,
  type PhotoState,
  type PhotoUpload,
  type UploadBody,
} from '#shared/ui/photo_driver'
import type { ShrunkBlob } from '#shared/ui/photo_shrink'

/*
 * T-UI-078, the photo driver (`shared/ui/photo_driver.ts`; docs/08 §3.1 "Photos in chat"; docs/09
 * §13.12 rule 15 "One upload at a time" and "Stopping"; chat part C5): the steps of a message's photos
 * in time, run with fake calls, a fake PUT, a fake shrink and a fake clock, so no browser is needed.
 * The clock ticks the driver once a second while it asks for it, as `useChatPhotos` does. A fake call
 * answers only when the test answers it, also after it was aborted, so a late answer can be tried;
 * the fake PUT answers 0 when it is aborted, as the browser's does.
 */

const CONVERSATION = 'c1'

type FakeFile = { name: string; shrink?: 'throws' | 'cannot_open' }

type Pending<A, T> = { args: A; signal: AbortSignal; answer: (value: T) => void; done: boolean }

type FakePut = {
  url: string
  blob: ShrunkBlob
  signal: AbortSignal
  progress: (fraction: number) => void
  answer: (status: number) => void
}

const file = (name: string, shrink?: FakeFile['shrink']): FakeFile => ({ name, shrink })

const state = (status: PhotoStatusName): PhotoResult<PhotoState> => ({
  ok: true,
  data: { status, rejection_reason: null },
})

const refused = (answer: PhotoAnswer) => ({ ok: false as const, answer })

const LIMITED = (seconds: number): PhotoAnswer => ({
  code: 'RATE_LIMITED',
  status: 429,
  retry_after_seconds: seconds,
})

function pending<A, T>(list: Pending<A, T>[], args: A, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve) => {
    const entry: Pending<A, T> = {
      args,
      signal,
      done: false,
      answer: (value) => {
        entry.done = true
        resolve(value)
      },
    }
    list.push(entry)
  })
}

function harness(options: { guest?: boolean; held?: readonly HeldPhoto[]; open?: boolean } = {}) {
  let clock = 1_000_000
  let nextTick = clock + 1000
  let keys = 0
  const timers: { at: number; wake: () => void }[] = []
  const creates: Pending<UploadBody, PhotoResult<PhotoUpload>>[] = []
  const completes: Pending<string, PhotoResult<PhotoState>>[] = []
  const gets: Pending<string, PhotoResult<PhotoState>>[] = []
  const puts: FakePut[] = []
  const blobs = new Map<string, ShrunkBlob>()
  const names = new Map<ShrunkBlob, string>()
  const putThrows = new Set<string>()
  const made: string[] = []
  const dropped: string[] = []
  const said: PhotoSay[] = []
  const asked: string[] = []
  const signedOut: string[] = []
  const inactive: string[] = []
  const lost: string[] = []

  const sleep = (ms: number, signal: AbortSignal) =>
    new Promise<void>((resolve) => {
      if (signal.aborted) {
        resolve()
        return
      }
      const timer = { at: clock + ms, wake: () => resolve() }
      timers.push(timer)
      signal.addEventListener(
        'abort',
        () => {
          const index = timers.indexOf(timer)
          if (index !== -1) timers.splice(index, 1)
          resolve()
        },
        { once: true }
      )
    })

  const calls = (conversationId: string): PhotoCalls => {
    asked.push(conversationId)
    return {
      guest: options.guest ?? false,
      create: (body, signal) => pending(creates, body, signal),
      complete: (photoId, signal) => pending(completes, photoId, signal),
      get: (photoId, signal) => pending(gets, photoId, signal),
    }
  }

  const driver = createPhotoDriver<FakeFile>(
    {
      shrink: async (chosen) => {
        if (chosen.shrink === 'throws') throw new Error('the canvas ran out of memory')
        if (chosen.shrink === 'cannot_open') return { ok: false, reason: 'cannot_open' }
        const blob = new Blob([`photo ${chosen.name} made smaller`], {
          type: 'image/jpeg',
        }) as ShrunkBlob
        blobs.set(chosen.name, blob)
        names.set(blob, chosen.name)
        return { ok: true, blob, width: 1600, height: 1200 }
      },
      put: (url, _headers, blob, progress, signal) => {
        if (putThrows.has(names.get(blob) ?? '')) throw new Error('a header the browser refused')
        return new Promise<number>((answer) => {
          puts.push({ url, blob, signal, progress, answer })
          signal.addEventListener('abort', () => answer(0), { once: true })
        })
      },
      now: () => clock,
      sleep,
      newKey: () => `k${(keys += 1)}`,
      makeUrl: (blob) => {
        const url = `blob:${names.get(blob) ?? 'held'}-${made.length}`
        made.push(url)
        return url
      },
      dropUrl: (url) => {
        dropped.push(url)
      },
      say: (words) => {
        said.push(words)
      },
    },
    options.held ?? []
  )
  driver.bind({
    calls,
    onSignedOut: (id) => {
      signedOut.push(id)
    },
    onShopInactive: (id) => {
      inactive.push(id)
    },
    onLost: (id) => {
      lost.push(id)
    },
  })
  driver.start()
  if (options.open !== false) driver.setConversation(CONVERSATION)

  const settle = () => new Promise<void>((resolve) => setImmediate(resolve))
  async function flush() {
    for (let round = 0; round < 5; round += 1) await settle()
  }

  // The clock moves on by `ms`, waking each sleep at its time and ticking once a second.
  async function advance(ms: number) {
    const end = clock + ms
    await flush()
    for (;;) {
      const at = Math.min(nextTick, ...timers.map((timer) => timer.at))
      if (at > end) break
      clock = at
      if (at === nextTick) {
        nextTick += 1000
        if (driver.snapshot().ticking) driver.tick()
      }
      for (const timer of timers.filter((item) => item.at <= clock)) {
        timers.splice(timers.indexOf(timer), 1)
        timer.wake()
      }
      await flush()
    }
    clock = end
    await flush()
  }

  const photos = () => driver.snapshot().photos.photos
  const kinds = () => photos().map((photo) => photo.status.kind)
  const reasons = () =>
    photos().map((photo): PhotoReason | null =>
      photo.status.kind === 'failed' ? photo.status.reason : null
    )
  const keyOf = (index: number) => photos()[index].key

  // The latest create answered with an address for `photoId`.
  function created(photoId: string) {
    const call = creates.findLast((item) => !item.done)
    if (call === undefined) throw new Error('no create is waiting')
    call.answer({
      ok: true,
      data: {
        photoId,
        putUrl: `https://storage.test/${photoId}`,
        headers: { 'Content-Type': 'image/jpeg' },
      },
    })
  }

  // One photo from its create to the answer of its finish.
  async function upTo(photoId: string, finish: PhotoStatusName = 'processing') {
    created(photoId)
    await flush()
    puts[puts.length - 1].answer(200)
    await flush()
    completes[completes.length - 1].answer(state(finish))
    await flush()
  }

  const getsFor = (photoId: string) => gets.filter((item) => item.args === photoId)

  return {
    driver,
    creates,
    completes,
    gets,
    puts,
    blobs,
    putThrows,
    made,
    dropped,
    said,
    asked,
    signedOut,
    inactive,
    lost,
    now: () => clock,
    flush,
    advance,
    photos,
    kinds,
    reasons,
    keyOf,
    created,
    upTo,
    getsFor,
  }
}

test.group('T-UI-078 the photo driver: one at a time, and what stops', () => {
  test('T-UI-078 the photos go up one at a time in the order chosen, and the next goes up while one is checked', async ({
    assert,
  }) => {
    const h = harness()
    h.driver.choose([file('a'), file('b')])
    await h.flush()
    assert.lengthOf(h.creates, 1)
    assert.deepEqual(h.kinds(), ['uploading', 'waiting'])
    // The body is the photo made smaller: a JPEG of its size, nothing of the chosen file.
    assert.deepEqual(h.creates[0].args, { mime: 'image/jpeg', bytes: h.blobs.get('a')?.size })
    h.created('p-a')
    await h.flush()
    assert.lengthOf(h.puts, 1)
    assert.strictEqual(h.puts[0].blob, h.blobs.get('a'))
    assert.equal(h.puts[0].url, 'https://storage.test/p-a')
    assert.lengthOf(h.creates, 1, 'b waits while a goes up')
    h.puts[0].answer(200)
    await h.flush()
    assert.lengthOf(h.completes, 1)
    assert.lengthOf(h.creates, 1, 'b waits while a is finished')
    h.completes[0].answer(state('processing'))
    await h.flush()
    assert.deepEqual(h.kinds(), ['checking', 'uploading'])
    assert.lengthOf(h.creates, 2)
    assert.deepEqual(h.creates[1].args, { mime: 'image/jpeg', bytes: h.blobs.get('b')?.size })
    assert.deepEqual(h.asked.slice(-2), [CONVERSATION, CONVERSATION])
  })

  test('T-UI-078 Remove of the photo going up aborts its PUT, and the next starts only once that is over', async ({
    assert,
  }) => {
    const h = harness()
    h.driver.choose([file('a'), file('b')])
    await h.flush()
    h.created('p-a')
    await h.flush()
    const put = h.puts[0]
    assert.isFalse(put.signal.aborted)
    h.driver.remove(h.keyOf(0))
    assert.isTrue(put.signal.aborted)
    assert.lengthOf(h.creates, 1, 'nothing starts before the aborted step is over')
    assert.deepEqual(h.said, [{ kind: 'removed' }])
    await h.flush()
    assert.lengthOf(h.creates, 2)
    assert.deepEqual(h.kinds(), ['uploading'])
    assert.deepEqual(h.dropped, [h.made[0]])
  })

  test('T-UI-078 an answer to an aborted call changes nothing, also after another chat has photos', async ({
    assert,
  }) => {
    const h = harness()
    h.driver.choose([file('a')])
    await h.flush()
    const stale = h.creates[0]
    h.driver.setConversation('c2')
    assert.isTrue(stale.signal.aborted)
    assert.deepEqual(h.kinds(), [])
    h.driver.choose([file('b')])
    await h.flush()
    assert.lengthOf(h.creates, 2)
    stale.answer({
      ok: true,
      data: { photoId: 'p-old', putUrl: 'https://storage.test/p-old', headers: {} },
    })
    await h.flush()
    assert.lengthOf(h.puts, 0)
    assert.deepEqual(h.kinds(), ['uploading'])
    assert.isNull(h.photos()[0].photoId)
    assert.equal(h.asked[h.asked.length - 1], 'c2')
  })

  test('T-UI-078 an answer about an earlier upload of a photo tried again never makes the new one ready', async ({
    assert,
  }) => {
    const h = harness()
    h.driver.choose([file('a')])
    await h.flush()
    await h.upTo('p1')
    await h.advance(POLL_EVERY_MS)
    assert.lengthOf(h.getsFor('p1'), 1)
    const old = h.gets[0]
    // The check takes so long that the clock gives up on it.
    await h.advance(POLL_FOR_MS)
    assert.deepEqual(h.reasons(), ['too_slow'])
    h.driver.retry(h.keyOf(0))
    await h.flush()
    await h.upTo('p2')
    assert.deepEqual(h.kinds(), ['checking'])
    // The old check now answers that its photo is ready: it is not this upload's word.
    old.answer(state('ready'))
    await h.flush()
    assert.deepEqual(h.kinds(), ['checking'])
    assert.equal(h.photos()[0].photoId, 'p2')
    await h.advance(POLL_EVERY_MS)
    assert.lengthOf(h.getsFor('p2'), 1)
    h.getsFor('p2')[0].answer(state('ready'))
    await h.flush()
    assert.deepEqual(h.kinds(), ['ready'])
  })

  test('T-UI-078 a 429 on an upload holds the queue until Retry-After, and fails nothing', async ({
    assert,
  }) => {
    const h = harness()
    h.driver.choose([file('a'), file('b')])
    await h.flush()
    h.creates[0].answer(refused(LIMITED(5)))
    await h.flush()
    assert.deepEqual(h.kinds(), ['waiting', 'waiting'])
    assert.equal(h.driver.snapshot().retryIn, 5)
    await h.advance(4000)
    assert.lengthOf(h.creates, 1)
    assert.equal(h.driver.snapshot().retryIn, 1)
    await h.advance(1000)
    assert.lengthOf(h.creates, 2)
    assert.deepEqual(h.kinds(), ['uploading', 'waiting'])
    assert.equal(h.driver.snapshot().retryIn, 0)
  })

  test('T-UI-078 a 429 on a check or a finish holds that photo’s step only', async ({ assert }) => {
    const h = harness()
    h.driver.choose([file('a'), file('b')])
    await h.flush()
    await h.upTo('p-a')
    await h.upTo('p-b')
    assert.deepEqual(h.kinds(), ['checking', 'checking'])
    await h.advance(POLL_EVERY_MS)
    h.getsFor('p-a')[0].answer(refused(LIMITED(5)))
    h.getsFor('p-b')[0].answer(state('processing'))
    await h.advance(POLL_EVERY_MS)
    // b is asked about every 2 s; a waits for its 5 seconds.
    assert.lengthOf(h.getsFor('p-b'), 2)
    assert.lengthOf(h.getsFor('p-a'), 1)
    h.getsFor('p-b')[1].answer(state('processing'))
    await h.advance(POLL_EVERY_MS)
    assert.lengthOf(h.getsFor('p-b'), 3)
    assert.lengthOf(h.getsFor('p-a'), 1)
    await h.advance(1000)
    assert.lengthOf(h.getsFor('p-a'), 2)
    assert.deepEqual(h.kinds(), ['checking', 'checking'])

    // A finish held by a 429 is asked again only after its wait.
    const f = harness()
    f.driver.choose([file('c')])
    await f.flush()
    f.created('p-c')
    await f.flush()
    f.puts[0].answer(200)
    await f.flush()
    f.completes[0].answer(refused(LIMITED(3)))
    await f.advance(2999)
    assert.lengthOf(f.completes, 1)
    await f.advance(1)
    assert.lengthOf(f.completes, 2)
  })

  test('T-UI-078 a refusal that the window takes over sends nothing more until the person acts, and leaves nothing going up', async ({
    assert,
  }) => {
    const h = harness()
    h.driver.choose([file('a'), file('b')])
    await h.flush()
    h.creates[0].answer(refused({ code: 'UNAUTHENTICATED', status: 401 }))
    await h.flush()
    assert.deepEqual(h.signedOut, [CONVERSATION])
    assert.deepEqual(h.kinds(), ['failed', 'waiting'])
    assert.isFalse(h.driver.snapshot().ticking)
    await h.advance(10_000)
    assert.lengthOf(h.creates, 1, 'no create goes to the refusal again')
    // Try again: one call, for a, the first in the strip.
    h.driver.retry(h.keyOf(0))
    await h.flush()
    assert.lengthOf(h.creates, 2)
    assert.deepEqual(h.kinds(), ['uploading', 'waiting'])

    // The same for a shop that is not active, on the finish.
    const s = harness()
    s.driver.choose([file('c'), file('d')])
    await s.flush()
    s.created('p-c')
    await s.flush()
    s.puts[0].answer(200)
    await s.flush()
    s.completes[0].answer(refused({ code: 'SHOP_NOT_ACTIVE', status: 403 }))
    await s.advance(10_000)
    assert.deepEqual(s.inactive, [CONVERSATION])
    assert.deepEqual(s.kinds(), ['failed', 'waiting'])
    assert.lengthOf(s.creates, 1)
    // Removing the refused photo lets the next one go.
    s.driver.remove(s.keyOf(0))
    await s.flush()
    assert.lengthOf(s.creates, 2)
  })

  test('T-UI-078 a guest’s 401 or 404 on a photo’s call drops the chat it was made for, named by its ID', async ({
    assert,
  }) => {
    const h = harness({ guest: true })
    h.driver.choose([file('a')])
    await h.flush()
    h.creates[0].answer(refused({ code: 'NOT_FOUND', status: 404 }))
    await h.flush()
    assert.deepEqual(h.lost, [CONVERSATION])
    assert.deepEqual(h.signedOut, [])
    assert.deepEqual(h.reasons(), ['upload_failed'])

    const c = harness({ guest: true })
    c.driver.choose([file('b')])
    await c.flush()
    await c.upTo('p-b')
    await c.advance(POLL_EVERY_MS)
    c.gets[0].answer(refused({ code: 'UNAUTHENTICATED', status: 401 }))
    await c.advance(POLL_EVERY_MS * 3)
    assert.deepEqual(c.lost, [CONVERSATION])
    assert.lengthOf(c.gets, 1, 'its checks stop')
  })
})

test.group('T-UI-078 the photo driver: the clock', () => {
  test('T-UI-078 a photo being checked is asked about every 2 seconds, and fails after 2 minutes', async ({
    assert,
  }) => {
    const h = harness()
    h.driver.choose([file('a')])
    await h.flush()
    await h.upTo('p-a')
    const start = h.now()
    await h.advance(POLL_EVERY_MS - 1)
    assert.lengthOf(h.gets, 0)
    await h.advance(1)
    assert.lengthOf(h.gets, 1)
    h.gets[0].answer(state('processing'))
    await h.advance(POLL_EVERY_MS - 1)
    assert.lengthOf(h.gets, 1)
    await h.advance(1)
    assert.lengthOf(h.gets, 2)
    let failedAt: number | null = null
    for (let step = 0; step < 200 && failedAt === null; step += 1) {
      for (const get of h.gets) if (!get.done) get.answer(state('processing'))
      await h.advance(1000)
      if (h.kinds()[0] === 'failed') failedAt = h.now()
    }
    assert.equal(failedAt === null ? null : failedAt - start, POLL_FOR_MS)
    assert.deepEqual(h.reasons(), ['too_slow'])
    assert.isAtMost(h.gets.length, POLL_FOR_MS / POLL_EVERY_MS)
    const asked = h.gets.length
    for (const get of h.gets) if (!get.done) get.answer(state('processing'))
    await h.advance(10_000)
    assert.lengthOf(h.gets, asked, 'no check after it failed')
  })

  test('T-UI-078 a PUT with no progress for 60 seconds is stopped and the photo is not added, and progress keeps it going', async ({
    assert,
  }) => {
    const h = harness()
    h.driver.choose([file('a'), file('b')])
    await h.flush()
    h.created('p-a')
    await h.flush()
    const put = h.puts[0]
    await h.advance(PUT_STALL_MS - STALL_CHECK_MS)
    assert.isFalse(put.signal.aborted)
    put.progress(0.5)
    await h.flush()
    assert.deepEqual(h.photos()[0].status, { kind: 'uploading', progress: 50 })
    await h.advance(PUT_STALL_MS - STALL_CHECK_MS)
    assert.isFalse(put.signal.aborted, '55 seconds after its progress, it goes on')
    await h.advance(STALL_CHECK_MS)
    assert.isTrue(put.signal.aborted, '60 seconds without progress stop it')
    await h.flush()
    assert.deepEqual(h.reasons(), ['no_connection', null])
    // The queue goes on with the next photo.
    assert.lengthOf(h.creates, 2)
  })
})

test.group('T-UI-078 the photo driver: what it keeps and lets go', () => {
  test('T-UI-078 each object URL is dropped exactly once: when its photo leaves, and at stop', async ({
    assert,
  }) => {
    const h = harness()
    h.driver.choose([file('a'), file('b'), file('c')])
    await h.flush()
    assert.lengthOf(h.made, 3)
    h.driver.remove(h.keyOf(0))
    assert.deepEqual(h.dropped, [h.made[0]])
    h.driver.stop()
    h.driver.stop()
    assert.sameMembers(h.dropped, h.made)
    assert.lengthOf(h.dropped, h.made.length)
    assert.deepEqual(h.kinds(), [])

    // Another conversation lets go of the photos of the first.
    const c = harness()
    c.driver.choose([file('d')])
    await c.flush()
    c.driver.setConversation('c2')
    assert.deepEqual(c.dropped, c.made)
    assert.lengthOf(c.made, 1)
  })

  test('T-UI-078 a shrink or a PUT that throws fails that photo and the next ones still go up', async ({
    assert,
  }) => {
    const h = harness()
    h.putThrows.add('b')
    h.driver.choose([file('a', 'throws'), file('b'), file('c')])
    await h.flush()
    assert.deepEqual(h.reasons()[0], 'cannot_open')
    assert.lengthOf(h.creates, 1)
    assert.deepEqual(h.creates[0].args, { mime: 'image/jpeg', bytes: h.blobs.get('b')?.size })
    h.created('p-b')
    await h.flush()
    assert.deepEqual(h.reasons(), ['cannot_open', 'no_connection', null])
    assert.deepEqual(h.kinds(), ['failed', 'failed', 'uploading'])
    assert.lengthOf(h.creates, 2)
  })

  test('T-UI-078 a choice beyond the room is refused each time, so its line is said again', async ({
    assert,
  }) => {
    const h = harness()
    h.driver.choose(['a', 'b', 'c', 'd', 'e', 'f'].map((name) => file(name)))
    await h.flush()
    assert.lengthOf(h.photos(), 5)
    assert.isTrue(h.driver.snapshot().photos.roomRefused)
    assert.equal(h.driver.snapshot().roomTurn, 1)
    h.driver.choose([file('g')])
    await h.flush()
    assert.lengthOf(h.photos(), 5)
    assert.equal(h.driver.snapshot().roomTurn, 2)
  })

  test('T-UI-078 "Photos ready to send." is said once, when the last photo on its way becomes ready', async ({
    assert,
  }) => {
    const h = harness()
    h.driver.choose([file('a'), file('b')])
    await h.flush()
    await h.upTo('p-a', 'ready')
    assert.deepEqual(h.said, [])
    await h.upTo('p-b', 'ready')
    assert.deepEqual(h.said, [{ kind: 'all_ready' }])
    await h.advance(5000)
    assert.deepEqual(h.said, [{ kind: 'all_ready' }])
  })
})

test.group('T-UI-075 the photos the launcher held', () => {
  const heldBlob = new Blob(['held'], { type: 'image/jpeg' }) as ShrunkBlob
  const held: HeldPhoto[] = [
    { conversationId: CONVERSATION, photoId: 'h1', blob: heldBlob, width: 1600, height: 900 },
    { conversationId: 'c9', photoId: 'h9', blob: heldBlob, width: 1600, height: 900 },
  ]

  test('T-UI-075 they stay held until the chat is known, then come back to their own chat only, once', async ({
    assert,
  }) => {
    const h = harness({ held, open: false })
    assert.isFalse(h.driver.snapshot().known)
    assert.strictEqual(h.driver.snapshot().toHold, held)
    h.driver.setConversation(CONVERSATION)
    assert.deepEqual(h.kinds(), ['ready'])
    assert.equal(h.photos()[0].photoId, 'h1')
    assert.deepEqual(
      h.driver.snapshot().toHold.map((photo) => photo.photoId),
      ['h1']
    )
    assert.lengthOf(h.made, 1)
    // A component mounted again (React's development check) gets the ready ones back.
    h.driver.stop()
    h.driver.start()
    h.driver.setConversation(CONVERSATION)
    assert.deepEqual(h.kinds(), ['ready'])
    assert.lengthOf(h.made, 2)
    assert.deepEqual(h.dropped, [h.made[0]])
    // One that was removed does not come back, and another chat gets none.
    h.driver.remove(h.keyOf(0))
    assert.deepEqual(h.driver.snapshot().toHold, [])
    h.driver.stop()
    h.driver.start()
    h.driver.setConversation(CONVERSATION)
    assert.deepEqual(h.kinds(), [])
  })

  test('T-UI-075 a first chat that is none, or another, drops them', async ({ assert }) => {
    const none = harness({ held, open: false })
    none.driver.setConversation(null)
    assert.deepEqual(none.driver.snapshot().toHold, [])
    none.driver.setConversation(CONVERSATION)
    assert.deepEqual(none.kinds(), [])

    const other = harness({ held, open: false })
    other.driver.setConversation('c2')
    assert.deepEqual(other.kinds(), [])
    assert.deepEqual(other.driver.snapshot().toHold, [])
  })
})
