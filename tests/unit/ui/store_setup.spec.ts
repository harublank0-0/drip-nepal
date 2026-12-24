import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from '@japa/runner'
import {
  afterStoreSave,
  newest,
  saveStore,
  seenBy,
  stillAsShown,
  storeState,
  type SaveAnswer,
  type StoreChange,
  type StoreNow,
  type StoreSetup,
} from '#shared/ui/store_setup'

/*
 * T-UI-101: the "Your store" section of the seller's settings (docs/08 §2.5; 01 FR-SHOP-016;
 * store part S4b): the state it names, when a press met by a 412 may be sent again, and how the
 * section and the form share one version without either sending back what the other never showed.
 * `saveStore` is the whole press: its turn, its version, the 412 met once, and what it ends as.
 */
const shop = (over: Partial<StoreSetup> = {}): StoreSetup => ({
  status: 'active',
  version: 4,
  storefront: { published_at: null, marketplace_listed: false },
  logo: null,
  banner: null,
  ...over,
})
const live = { published_at: '2026-12-24T04:00:00.000Z', marketplace_listed: false }

test.group('T-UI-101 the store section', () => {
  test('T-UI-101 the state is what customers find at the link', ({ assert }) => {
    assert.equal(storeState(shop()), 'draft')
    assert.equal(storeState(shop({ storefront: live })), 'published')
    for (const status of ['pending_review', 'rejected', 'suspended', 'closed']) {
      assert.equal(storeState(shop({ status, storefront: live })), 'closed', status)
    }
  })

  test('T-UI-101 a press is sent again only when what it changes is still as shown', ({
    assert,
  }) => {
    const shown = shop({ logo: { media_asset_id: 'a' } })
    // Somebody changed the description, which this section does not show.
    const described = shop({ ...shown, version: 5 })
    for (const change of [
      { published: true },
      { marketplace_listed: true },
      { logo_media_id: 'b' },
      { banner_media_id: null },
    ]) {
      assert.isTrue(stillAsShown(shown, described, change))
    }
    assert.isFalse(stillAsShown(shown, shop({ storefront: live }), { published: true }))
    const listed = shop({ storefront: { published_at: null, marketplace_listed: true } })
    assert.isFalse(stillAsShown(shown, listed, { marketplace_listed: true }))
    assert.isFalse(stillAsShown(shown, shop({ logo: null }), { logo_media_id: 'b' }))
    const covered = shop({ ...shown, banner: { media_asset_id: 'c' } })
    assert.isFalse(stillAsShown(shown, covered, { banner_media_id: 'd' }))
    assert.isTrue(stillAsShown(shown, covered, { logo_media_id: 'b' }))
  })

  test('T-UI-101 the form steps to a version only when it stood on the one before', ({
    assert,
  }) => {
    const [form, saved] = [{ version: 4 }, { version: 5 }]
    assert.equal(afterStoreSave(form, 4, saved), saved)
    // Version 5 was somebody else's: the form keeps 4, and its own save meets the 412.
    assert.equal(afterStoreSave(form, 5, { version: 6 }), form)
    assert.equal(newest(form, saved), saved)
    assert.equal(newest(saved, form), saved)
    assert.equal(newest(form, { version: 4 }), form)
  })

  // One press against answers given in order; what was sent, and how long it waited.
  async function pressed(
    change: StoreChange,
    pages: Partial<StoreNow<StoreSetup>>[],
    answers: (SaveAnswer<StoreSetup> | null)[]
  ) {
    const sent: number[] = []
    const found: number[] = []
    let waits = 0
    const result = await saveStore<StoreSetup>({
      change,
      seen: seenBy(shop(), change),
      now: () => ({
        shop: shop(),
        busy: false,
        limited: false,
        gone: false,
        ...pages[Math.min(waits, pages.length - 1)],
      }),
      send: async (_change, version) => {
        sent.push(version)
        return answers[sent.length - 1]
      },
      onFound: (current) => found.push(current.version),
      pause: async () => {
        if (++waits > 20) throw new Error('it waits for ever')
      },
    })
    return { result, sent, found, waits }
  }
  const conflict = (current: StoreSetup): SaveAnswer<StoreSetup> => ({
    ok: false,
    problem: { type: '', title: '', status: 412, code: 'VERSION_CONFLICT', request_id: '' },
    current,
  })

  test('T-UI-101 a picture that is ready while another save runs waits for its turn', async ({
    assert,
  }) => {
    const saved = shop({ version: 6 })
    const { result, sent, waits } = await pressed(
      { logo_media_id: 'a' },
      [{ busy: true }, { busy: true }, { shop: shop({ version: 5 }) }],
      [{ ok: true, shop: saved }]
    )
    // On the version of the save it waited for, not on the one its page was drawn with.
    assert.deepEqual([sent, waits], [[5], 2])
    assert.deepEqual(result, { kind: 'saved', from: 5, shop: saved })
    // Another request got in first: one more wait, never a silent failure.
    const beaten = await pressed({ logo_media_id: 'a' }, [{}], [null, { ok: true, shop: saved }])
    assert.deepEqual([beaten.result.kind, beaten.sent, beaten.waits], ['saved', [4, 4], 1])
  })

  test('T-UI-101 a picture that waited does not replace one that somebody else set meanwhile', async ({
    assert,
  }) => {
    const theirs = shop({ version: 5, logo: { media_asset_id: 'theirs' } })
    const waited = await pressed({ logo_media_id: 'mine' }, [{ busy: true }, { shop: theirs }], [])
    assert.deepEqual([waited.result.kind, waited.sent], ['moved', []])
    // Another member of the shop that changed meanwhile is no reason to stop.
    const cover = shop({ version: 5, banner: { media_asset_id: 'theirs' } })
    const beside = await pressed(
      { logo_media_id: 'mine' },
      [{ busy: true }, { shop: cover }],
      [{ ok: true, shop: shop({ version: 6 }) }]
    )
    assert.deepEqual([beside.result.kind, beside.sent], ['saved', [5]])
  })

  test('T-UI-101 a 412 sends the press once more, on the version saved now, or says that it moved', async ({
    assert,
  }) => {
    const described = shop({ version: 7 })
    const again = await pressed(
      { published: true },
      [{}],
      [conflict(described), { ok: true, shop: shop({ version: 8, storefront: live }) }]
    )
    assert.deepEqual([again.result.kind, again.sent, again.found], ['saved', [4, 7], [7]])

    const elsewhere = await pressed(
      { published: true },
      [{}],
      [conflict(shop({ version: 7, storefront: live }))]
    )
    assert.deepEqual([elsewhere.result.kind, elsewhere.sent], ['moved', [4]])
    assert.deepEqual(elsewhere.found, [7], 'the page shows what is saved now')

    const twice = await pressed(
      { published: true },
      [{}],
      [conflict(described), conflict(shop({ version: 9 }))]
    )
    assert.deepEqual([twice.result.kind, twice.sent, twice.found], ['moved', [4, 7], [7, 9]])
  })

  test('T-UI-101 nothing is sent into a rate limit or for a page that is gone, and the rest is told apart', async ({
    assert,
  }) => {
    for (const [page, kind] of [
      [{ limited: true, busy: true }, 'limited'],
      [{ gone: true, busy: true }, 'gone'],
    ] as const) {
      const { result, sent } = await pressed({ published: true }, [page], [])
      assert.deepEqual([result.kind, sent], [kind, []])
    }
    const problem = { type: '', title: '', status: 422, code: 'VALIDATION_FAILED', request_id: '' }
    const refused = await pressed(
      { published: true },
      [{}],
      [{ ok: false, problem, current: null }]
    )
    assert.deepEqual(refused.result, { kind: 'refused', problem })
    const offline = await pressed({ published: true }, [{}], [{ ok: false, offline: true }])
    assert.deepEqual(offline.result, { kind: 'offline' })
  })

  test('T-UI-101 the marketplace switch is explained in the product owner’s words', ({
    assert,
  }) => {
    const texts = JSON.parse(
      readFileSync(join(process.cwd(), 'resources/lang/en/seller.json'), 'utf8')
    ) as Record<string, string>
    assert.equal(texts['store.marketplace'], 'Show in marketplace')
    assert.equal(
      texts['store.marketplace_help'],
      'Customers can always shop your published store using its link. Turn this on to appear in Drip Nepal discovery.'
    )
  })
})
