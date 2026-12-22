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
  // The next call of each name throws instead of answering, once.
  const throwNext = new Set<'create' | 'complete' | 'get'>()
  const made: string[] = []
  const dropped: string[] = []
  const said: PhotoSay[] = []
  const asked: string[] = []
  const signedOut: string[] = []
  const inactive: string[] = []
  const blocked: [string, string][] = []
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
      create: (body, signal) => {
        if (throwNext.delete('create')) throw new Error('the call blew up')
        return pending(creates, body, signal)
      },
      complete: (photoId, signal) => {
        if (throwNext.delete('complete')) throw new Error('the call blew up')
        return pending(completes, photoId, signal)
      },
      get: (photoId, signal) => {
        if (throwNext.delete('get')) throw new Error('the call blew up')
        return pending(gets, photoId, signal)
      },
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
    onBlocked: (id, by) => {
      blocked.push([id, by])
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
      // A timer that was due while the tab slept wakes now, not in the past.
      clock = Math.max(clock, at)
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

  // The tab sleeps: the clock jumps by `ms` and nothing runs meanwhile, no tick and no timer. The
  // timers that were due wake overdue at the next `advance`, which also ticks once at once.
  async function sleepThrough(ms: number) {
    await flush()
    clock += ms
    nextTick = clock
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
    throwNext,
    made,
    dropped,
    said,
    asked,
    signedOut,
    inactive,
    blocked,
    lost,
    now: () => clock,
    flush,
    advance,
    sleepThrough,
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

  test('T-UI-078 Try again stops the old check at once, so the new upload is asked about on its own turn, not when the old read returns', async ({
    assert,
  }) => {
    const h = harness()
    h.driver.choose([file('a')])
    await h.flush()
    await h.upTo('p1')
    await h.advance(POLL_EVERY_MS)
    const old = h.getsFor('p1')[0]
    // The check takes so long that the clock gives up on it, with its read still out.
    await h.advance(POLL_FOR_MS)
    assert.deepEqual(h.reasons(), ['too_slow'])
    assert.isFalse(old.signal.aborted)
    h.driver.retry(h.keyOf(0))
    assert.isTrue(old.signal.aborted, 'Try again stops the old check')
    await h.flush()
    await h.upTo('p2')
    assert.deepEqual(h.kinds(), ['checking'])
    // The old read never answers, and the new upload is asked about after its 2 seconds all the same.
    await h.advance(POLL_EVERY_MS)
    assert.lengthOf(h.getsFor('p2'), 1)
    h.getsFor('p2')[0].answer(state('ready'))
    await h.flush()
    assert.deepEqual(h.kinds(), ['ready'])

    // Try again on a photo that is not failed stops no check.
    const k = harness()
    k.driver.choose([file('b')])
    await k.flush()
    await k.upTo('p3')
    await k.advance(POLL_EVERY_MS)
    const read = k.getsFor('p3')[0]
    k.driver.retry(k.keyOf(0))
    assert.isFalse(read.signal.aborted, 'a photo being checked is not tried again')
    assert.deepEqual(k.kinds(), ['checking'])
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

  test('T-UI-078 a 429 on a check or a finish makes that photo’s own call wait, and the other photos’ checks are asked as before', async ({
    assert,
  }) => {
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

  test('T-UI-078 a 429 on a check holds that photo without failing it, the other checks go on, and no upload starts until the hold ends', async ({
    assert,
  }) => {
    const h = harness()
    h.driver.choose([file('a'), file('b'), file('c')])
    await h.flush()
    // a is being checked and b goes up, with c waiting for its turn.
    await h.upTo('p-a')
    assert.deepEqual(h.kinds(), ['checking', 'uploading', 'waiting'])
    await h.advance(POLL_EVERY_MS)
    assert.lengthOf(h.getsFor('p-a'), 1)
    // At 2 seconds a 429 holds a until 12 seconds.
    h.getsFor('p-a')[0].answer(refused(LIMITED(10)))
    await h.flush()
    assert.deepEqual(h.kinds(), ['checking', 'uploading', 'waiting'], 'held, not failed')
    assert.equal(h.driver.snapshot().retryIn, 10)
    // b is finished and is checked, and c, whose turn it is now, still waits: the limit is the caller's.
    await h.upTo('p-b')
    assert.deepEqual(h.kinds(), ['checking', 'checking', 'waiting'])
    assert.lengthOf(h.creates, 2, 'no upload starts while a photo is held')
    await h.advance(POLL_EVERY_MS)
    assert.lengthOf(h.getsFor('p-b'), 1, 'b is asked while a is held')
    h.getsFor('p-b')[0].answer(state('processing'))
    await h.advance(POLL_EVERY_MS)
    assert.lengthOf(h.getsFor('p-b'), 2, 'b is asked again')
    assert.lengthOf(h.getsFor('p-a'), 1, 'a is not asked while it is held')
    assert.lengthOf(h.creates, 2)
    await h.advance(5000)
    assert.equal(h.driver.snapshot().retryIn, 1)
    assert.lengthOf(h.creates, 2, 'a second before the hold ends')
    await h.advance(1000)
    assert.lengthOf(h.creates, 3, 'c goes up when the hold ends')
    assert.deepEqual(h.kinds(), ['checking', 'checking', 'uploading'])
    assert.lengthOf(h.getsFor('p-a'), 2, 'and a is asked again')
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

  test('T-UI-078 a block that refuses a photo’s call is told with its chat and its side, and stops the queue', async ({
    assert,
  }) => {
    for (const by of ['customer', 'shop']) {
      const h = harness({ guest: by === 'shop' })
      h.driver.choose([file('a'), file('b')])
      await h.flush()
      h.creates[0].answer(refused({ code: 'CHAT_BLOCKED', status: 403, blocked_by: by }))
      await h.advance(10_000)
      assert.deepEqual(h.blocked, [[CONVERSATION, by]])
      assert.deepEqual(h.kinds(), ['failed', 'waiting'])
      assert.deepEqual(h.reasons(), ['upload_failed', null])
      assert.lengthOf(h.creates, 1, 'no create goes to the block again')
      // Once the block is lifted, "Try again" moves the queue on.
      h.driver.retry(h.keyOf(0))
      await h.flush()
      assert.lengthOf(h.creates, 2)
    }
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

  test('T-UI-078 a choice ends the stop that a refusal made, and so does another conversation', async ({
    assert,
  }) => {
    const h = harness()
    h.driver.choose([file('a'), file('b')])
    await h.flush()
    h.creates[0].answer(refused({ code: 'UNAUTHENTICATED', status: 401 }))
    await h.flush()
    assert.deepEqual(h.signedOut, [CONVERSATION])
    await h.advance(10_000)
    assert.lengthOf(h.creates, 1, 'the queue is stopped')
    assert.deepEqual(h.kinds(), ['failed', 'waiting'])
    // A choice: the queue moves on, b goes up and c, made smaller, waits behind it.
    h.driver.choose([file('c')])
    await h.flush()
    assert.lengthOf(h.creates, 2)
    assert.deepEqual(h.kinds(), ['failed', 'uploading', 'waiting'])

    // Stopped again; the chat that is open changes, and the first photo of the new one goes up.
    h.creates[1].answer(refused({ code: 'UNAUTHENTICATED', status: 401 }))
    await h.flush()
    assert.deepEqual(h.kinds(), ['failed', 'failed', 'waiting'])
    await h.advance(10_000)
    assert.lengthOf(h.creates, 2, 'stopped again')
    h.driver.setConversation('c2')
    h.driver.choose([file('d')])
    await h.flush()
    assert.lengthOf(h.creates, 3)
    assert.deepEqual(h.kinds(), ['uploading'])
    assert.equal(h.asked[h.asked.length - 1], 'c2')
  })

  test('T-UI-078 stop aborts the call, the PUT and the check in flight, and an answer after it changes nothing', async ({
    assert,
  }) => {
    // One photo, held at each of its steps in turn.
    async function inFlightAt(step: 'create' | 'put' | 'complete' | 'get') {
      const h = harness()
      h.driver.choose([file('a')])
      await h.flush()
      if (step === 'create') {
        return { h, signal: h.creates[0].signal, late: () => h.created('p-late') }
      }
      h.created('p-a')
      await h.flush()
      if (step === 'put') {
        return { h, signal: h.puts[0].signal, late: () => h.puts[0].answer(200) }
      }
      h.puts[0].answer(200)
      await h.flush()
      if (step === 'complete') {
        return {
          h,
          signal: h.completes[0].signal,
          late: () => h.completes[0].answer(state('ready')),
        }
      }
      h.completes[0].answer(state('processing'))
      await h.flush()
      await h.advance(POLL_EVERY_MS)
      return { h, signal: h.gets[0].signal, late: () => h.gets[0].answer(state('ready')) }
    }

    for (const step of ['create', 'put', 'complete', 'get'] as const) {
      const { h, signal, late } = await inFlightAt(step)
      assert.isFalse(signal.aborted, `${step} is in flight`)
      h.driver.stop()
      assert.isTrue(signal.aborted, `stop aborts the ${step}`)
      const counts = () => [h.creates.length, h.puts.length, h.completes.length, h.gets.length]
      const before = counts()
      late()
      await h.advance(10_000)
      assert.deepEqual(counts(), before, `a late answer to the ${step} asks for nothing more`)
      assert.deepEqual(h.kinds(), [], step)
      assert.deepEqual(h.said, [], step)
      assert.deepEqual(h.driver.snapshot().toHold, [], step)
    }
  })

  test('T-UI-078 a refusal that answers a finish or a check that was aborted is not acted on', async ({
    assert,
  }) => {
    // A finish is out when its photo is removed: the late 401 neither signs out nor stops the queue.
    const h = harness()
    h.driver.choose([file('a'), file('b')])
    await h.flush()
    h.created('p-a')
    await h.flush()
    h.puts[0].answer(200)
    await h.flush()
    const finish = h.completes[0]
    h.driver.remove(h.keyOf(0))
    assert.isTrue(finish.signal.aborted)
    finish.answer(refused({ code: 'UNAUTHENTICATED', status: 401 }))
    await h.flush()
    assert.deepEqual(h.signedOut, [])
    assert.lengthOf(h.creates, 2, 'the queue goes on: b goes up')
    assert.deepEqual(h.kinds(), ['uploading'])

    // A guest's check is out when its photo is removed: the late 404 does not drop the chat.
    const c = harness({ guest: true })
    c.driver.choose([file('c')])
    await c.flush()
    await c.upTo('p-c')
    await c.advance(POLL_EVERY_MS)
    const read = c.gets[0]
    c.driver.remove(c.keyOf(0))
    assert.isTrue(read.signal.aborted)
    read.answer(refused({ code: 'NOT_FOUND', status: 404 }))
    await c.advance(POLL_EVERY_MS * 3)
    assert.deepEqual(c.lost, [])
    assert.lengthOf(c.gets, 1)
  })

  test('T-UI-078 a call that throws instead of answering fails that photo, a check is asked again, and the later photos still go up', async ({
    assert,
  }) => {
    const h = harness()
    h.throwNext.add('create')
    h.driver.choose([file('a'), file('b'), file('c')])
    await h.flush()
    // a: its call for an address threw, and b goes up.
    assert.deepEqual(h.reasons(), ['no_connection', null, null])
    assert.lengthOf(h.creates, 1)
    h.created('p-b')
    await h.flush()
    // b: its finish threw, and c goes up.
    h.throwNext.add('complete')
    h.puts[0].answer(200)
    await h.flush()
    assert.deepEqual(h.reasons(), ['no_connection', 'no_connection', null])
    assert.lengthOf(h.completes, 0)
    assert.lengthOf(h.creates, 2)
    await h.upTo('p-c')
    assert.deepEqual(h.kinds(), ['failed', 'failed', 'checking'])
    // c: a check that threw is no answer: it is asked again at the next turn and does not fail.
    h.throwNext.add('get')
    await h.advance(POLL_EVERY_MS)
    assert.deepEqual(h.kinds(), ['failed', 'failed', 'checking'])
    assert.lengthOf(h.gets, 0)
    await h.advance(POLL_EVERY_MS)
    assert.lengthOf(h.getsFor('p-c'), 1)
    h.getsFor('p-c')[0].answer(state('ready'))
    await h.flush()
    assert.deepEqual(h.kinds(), ['failed', 'failed', 'ready'])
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

  test('T-UI-078 a tab that slept does not fail a check that is answered on its return', async ({
    assert,
  }) => {
    const h = harness()
    h.driver.choose([file('a')])
    await h.flush()
    await h.upTo('p-a')
    await h.advance(POLL_EVERY_MS)
    assert.lengthOf(h.gets, 1)
    // The tab sleeps for 3 minutes with the check asked at 2 seconds; on its return one tick comes.
    await h.sleepThrough(3 * 60_000)
    await h.advance(0)
    assert.deepEqual(h.kinds(), ['checking'], 'not failed as too slow')
    h.gets[0].answer(state('ready'))
    await h.flush()
    assert.deepEqual(h.kinds(), ['ready'])
  })

  test('T-UI-078 the time a tab slept is not counted at all: a check fails 2 minutes after it began, less the sleep', async ({
    assert,
  }) => {
    const h = harness()
    h.driver.choose([file('a')])
    await h.flush()
    await h.upTo('p-a')
    await h.advance(POLL_EVERY_MS)
    await h.sleepThrough(10 * 60_000)
    await h.advance(0)
    const woke = h.now()
    assert.deepEqual(h.kinds(), ['checking'])
    // Its 2 seconds before the sleep count, and so does every second after it.
    let failedAt: number | null = null
    for (let step = 0; step < 200 && failedAt === null; step += 1) {
      for (const get of h.gets) if (!get.done) get.answer(state('processing'))
      await h.advance(1000)
      if (h.kinds()[0] === 'failed') failedAt = h.now()
    }
    assert.equal(failedAt === null ? null : failedAt - woke, POLL_FOR_MS - POLL_EVERY_MS)
    assert.deepEqual(h.reasons(), ['too_slow'])
  })

  test('T-UI-078 a tab that slept does not stop a PUT as stalled, and a stall after it still does', async ({
    assert,
  }) => {
    // The overdue timer of the PUT's watch and the overdue tick may come in either order.
    for (const order of ['timers first', 'tick first'] as const) {
      const h = harness()
      h.driver.choose([file('a'), file('b')])
      await h.flush()
      h.created('p-a')
      await h.flush()
      const put = h.puts[0]
      put.progress(0.5)
      await h.sleepThrough(5 * 60_000)
      if (order === 'tick first') h.driver.tick()
      await h.advance(0)
      assert.isFalse(put.signal.aborted, `${order}: 5 minutes asleep are not 5 minutes stalled`)
      assert.deepEqual(h.photos()[0].status, { kind: 'uploading', progress: 50 })
      // Awake again, the 60 seconds without progress count as they did.
      await h.advance(PUT_STALL_MS - STALL_CHECK_MS)
      assert.isFalse(put.signal.aborted, `${order}: 55 seconds after its return, it goes on`)
      await h.advance(STALL_CHECK_MS)
      assert.isTrue(put.signal.aborted, `${order}: 60 seconds without progress stop it`)
      await h.flush()
      assert.deepEqual(h.reasons(), ['no_connection', null])
    }
  })

  test('T-UI-078 what is stamped after a sleep counts from the clock of the photos: a 429’s wait, a check’s 2 minutes and a PUT’s stall', async ({
    assert,
  }) => {
    // A 429 after the sleep waits its own 5 seconds, not the 10 minutes asleep and not none.
    const h = harness()
    h.driver.choose([file('a'), file('b')])
    await h.flush()
    await h.sleepThrough(10 * 60_000)
    await h.advance(0)
    h.creates[0].answer(refused(LIMITED(5)))
    await h.flush()
    assert.deepEqual(h.kinds(), ['waiting', 'waiting'])
    assert.equal(h.driver.snapshot().retryIn, 5)
    await h.advance(4000)
    assert.lengthOf(h.creates, 1)
    await h.advance(1000)
    assert.lengthOf(h.creates, 2)

    // A check that begins after the sleep still has its 2 minutes.
    const c = harness()
    c.driver.choose([file('b')])
    await c.flush()
    c.created('p-b')
    await c.flush()
    await c.sleepThrough(10 * 60_000)
    await c.advance(0)
    c.puts[0].answer(200)
    await c.flush()
    c.completes[0].answer(state('processing'))
    await c.flush()
    assert.deepEqual(c.kinds(), ['checking'])
    const start = c.now()
    let failedAt: number | null = null
    for (let step = 0; step < 200 && failedAt === null; step += 1) {
      for (const get of c.gets) if (!get.done) get.answer(state('processing'))
      await c.advance(1000)
      if (c.kinds()[0] === 'failed') failedAt = c.now()
    }
    assert.equal(failedAt === null ? null : failedAt - start, POLL_FOR_MS)

    // A PUT that begins after the sleep stalls 60 seconds after its start, or after its last progress.
    for (const moved of [false, true]) {
      const p = harness()
      p.driver.choose([file('c')])
      await p.flush()
      await p.sleepThrough(5 * 60_000)
      await p.advance(0)
      p.created('p-c')
      await p.flush()
      const put = p.puts[0]
      if (moved) {
        await p.advance(30_000)
        put.progress(0.5)
      }
      await p.advance(PUT_STALL_MS - STALL_CHECK_MS)
      assert.isFalse(put.signal.aborted, `progress ${moved}: 55 seconds without progress`)
      await p.advance(STALL_CHECK_MS)
      assert.isTrue(put.signal.aborted, `progress ${moved}: 60 seconds without progress`)
    }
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

  test('T-UI-078 "photo n ready" after a retry names the photo that was tried again, and only that one', async ({
    assert,
  }) => {
    const h = harness()
    h.driver.choose([file('a'), file('b'), file('c')])
    await h.flush()
    await h.upTo('p-a', 'ready')
    // Storage answers b's PUT with a server error, and c goes up in its place.
    h.created('p-b')
    await h.flush()
    h.puts[1].answer(500)
    await h.flush()
    assert.deepEqual(h.kinds(), ['ready', 'failed', 'uploading'])
    h.driver.retry(h.keyOf(1))
    assert.deepEqual(h.kinds(), ['ready', 'waiting', 'uploading'])
    await h.upTo('p-c')
    assert.deepEqual(h.kinds(), ['ready', 'uploading', 'checking'])
    assert.deepEqual(h.said, [])
    // b is ready while c is still being checked: the line is for the second photo.
    await h.upTo('p-b2', 'ready')
    assert.deepEqual(h.kinds(), ['ready', 'ready', 'checking'])
    assert.deepEqual(h.said, [{ kind: 'ready', n: 2 }])
    // c was not tried again, so it is the end of them all, said once for all.
    await h.advance(POLL_EVERY_MS)
    h.getsFor('p-c')[0].answer(state('ready'))
    await h.flush()
    assert.deepEqual(h.said, [{ kind: 'ready', n: 2 }, { kind: 'all_ready' }])
  })

  test('T-UI-078 Remove of a photo being checked ends its check and drops its URL once', async ({
    assert,
  }) => {
    const h = harness()
    h.driver.choose([file('a')])
    await h.flush()
    await h.upTo('p-a')
    await h.advance(POLL_EVERY_MS)
    const read = h.gets[0]
    assert.isFalse(read.signal.aborted)
    h.driver.remove(h.keyOf(0))
    assert.isTrue(read.signal.aborted, 'its check is aborted')
    assert.deepEqual(h.dropped, [h.made[0]])
    assert.deepEqual(h.said, [{ kind: 'removed' }])
    read.answer(state('ready'))
    await h.advance(10_000)
    assert.lengthOf(h.gets, 1, 'no more checks')
    assert.deepEqual(h.kinds(), [])
    assert.deepEqual(h.said, [{ kind: 'removed' }], 'a late "ready" says nothing')
    h.driver.stop()
    assert.deepEqual(h.dropped, [h.made[0]], 'dropped once, not again at stop')
  })

  test('T-UI-078 the photos that a send took leave the strip, and their URLs are dropped once', async ({
    assert,
  }) => {
    const h = harness()
    h.driver.choose([file('a'), file('b'), file('c')])
    await h.flush()
    await h.upTo('p-a', 'ready')
    await h.upTo('p-b', 'ready')
    await h.upTo('p-c', 'ready')
    assert.deepEqual(h.kinds(), ['ready', 'ready', 'ready'])
    assert.lengthOf(h.made, 3)
    h.driver.sent(['p-a', 'p-c', 'p-unknown'])
    assert.deepEqual(h.kinds(), ['ready'])
    assert.sameMembers(h.dropped, [h.made[0], h.made[2]])
    assert.lengthOf(h.dropped, 2)
    assert.deepEqual(
      h.driver.snapshot().toHold.map((photo) => photo.photoId),
      ['p-b']
    )
    h.driver.stop()
    assert.sameMembers(h.dropped, h.made)
    assert.lengthOf(h.dropped, 3, 'each once')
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
