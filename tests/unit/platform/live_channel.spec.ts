import { test } from '@japa/runner'
import transmit from '@adonisjs/transmit/services/main'
import { InvariantViolation } from '#exceptions/programming_errors'
import { CONVERSATION_CHANNEL, SHOP_INBOX_CHANNEL } from '#modules/messaging/queries'
import {
  assertLiveChannelPattern,
  assertLiveChannelPatternsDisjoint,
  liveChannelPatternsOverlap,
  matchesLiveChannel,
} from '#modules/platform/live'
import { errorLogFields } from '#modules/platform/log_fields'
import { LIVE_CHANNEL_RULES, registerLiveChannelRules } from '#start/live'

/*
 * T-SHOP-013, `matchesLiveChannel` (ADR-0021, docs/07 §4.5): the
 * test that decides whether a channel is one the application has a rule for.
 * Transmit lets a subscribe through for a channel that matches no rule, so the
 * subscribe route refuses what this does not accept. It accepts a channel only
 * when it has the pattern's number of segments, each literal segment equal and
 * each `:param` segment not empty and not starting with `:` (a channel is a
 * name, never a pattern), so a leading or trailing slash, an empty segment, an
 * extra segment and a pattern in place of a name are refused. The last group holds it to
 * Transmit's own matcher: whatever it accepts, Transmit ties to the same
 * pattern, so the rule that Transmit runs is the rule the application meant.
 * `liveChannelPatternsOverlap` tells whether two patterns could match a common channel (same
 * number of segments; at every position equal literals or a `:param` on either side), and
 * `assertLiveChannelPatternsDisjoint`, which `registerLiveChannelRules` in start/live.ts runs
 * before it registers any rule, throws `InvariantViolation` naming both patterns of the first
 * pair that overlaps.
 *
 * T-SHOP-018 (chat part C2, docs/07 §4.8 "One table"): the rule table in use and its checks.
 * `LIVE_CHANNEL_RULES` holds the two chat patterns, which are disjoint and each readable by
 * `matchesLiveChannel` (`assertLiveChannelPattern`), so a bad table fails here whatever the load
 * of start/live.ts does; `registerLiveChannelRules` throws on a table with two overlapping
 * patterns, or with one that cannot be read, and registers none of its rules; and
 * `errorLogFields`, the helper of the live-update and setting logs, gives an error's class and a
 * string `code` as `sql_state` and nothing else. The conversation channel's rule over HTTP is
 * tests/functional/messaging/conversation_channel.spec.ts.
 */

const SHOP = 'chat/shops/:shopId'
const ID = '3f2b8c1e-4d5a-4b6c-9e7f-0a1b2c3d4e5f'

test.group('T-SHOP-013 matchesLiveChannel', () => {
  test('T-SHOP-013 {label} matches')
    .with([
      { label: 'a literal segment and a param', channel: `chat/shops/${ID}`, pattern: SHOP },
      { label: 'a pattern of literals only', channel: 'ping/all', pattern: 'ping/all' },
      { label: 'a param between literals', channel: 'a/1/b', pattern: 'a/:x/b' },
      { label: 'two params', channel: 'a/1/2', pattern: 'a/:x/:y' },
      { label: 'a param holding a dot', channel: 'chat/shops/a.b', pattern: SHOP },
    ])
    .run(({ assert }, { channel, pattern }) => {
      assert.isTrue(matchesLiveChannel(channel, pattern))
    })

  test('T-SHOP-013 {label} does not match')
    .with([
      { label: 'another literal', channel: 'nothing/here' },
      { label: 'a literal in another case', channel: `Chat/shops/${ID}` },
      { label: 'a missing segment', channel: 'chat/shops' },
      { label: 'an extra segment', channel: `chat/shops/${ID}/extra` },
      { label: 'two params', channel: `chat/shops/${ID}/${ID}` },
      { label: 'an empty param', channel: 'chat/shops/' },
      { label: 'an empty segment between literals', channel: `chat//${ID}` },
      { label: 'two empty segments at the end', channel: 'chat/shops//' },
      { label: 'a leading slash', channel: `/chat/shops/${ID}` },
      { label: 'a trailing slash', channel: `chat/shops/${ID}/` },
      { label: 'a leading and a trailing slash', channel: `/chat/shops/${ID}/` },
      { label: 'the pattern itself, with its param name', channel: SHOP },
      { label: 'a param segment that starts with a colon', channel: 'chat/shops/:id' },
      { label: 'a param segment that is a lone colon', channel: 'chat/shops/:' },
      { label: 'an empty channel', channel: '' },
      { label: 'a slash', channel: '/' },
    ])
    .run(({ assert }, { channel }) => {
      assert.isFalse(matchesLiveChannel(channel, SHOP))
    })

  test('T-SHOP-013 a pattern with {label} matches no channel')
    .with([
      { label: 'a leading slash', pattern: '/chat/shops/:shopId' },
      { label: 'a trailing slash', pattern: 'chat/shops/:shopId/' },
      { label: 'an empty segment', pattern: 'chat//:shopId' },
      { label: 'a wildcard', pattern: 'chat/*' },
      { label: 'an optional param', pattern: 'chat/shops/:shopId?' },
      { label: 'a param with a suffix', pattern: 'chat/shops/:file.json' },
      { label: 'a param with no name', pattern: 'chat/:' },
      { label: 'no text', pattern: '' },
    ])
    .run(({ assert }, { pattern }) => {
      for (const channel of [
        pattern,
        `chat/shops/${ID}`,
        'chat/x',
        'chat/x/y',
        'chat/',
        'chat/*',
        '',
      ]) {
        assert.isFalse(matchesLiveChannel(channel, pattern), JSON.stringify(channel))
      }
    })
})

/*
 * The claim of the comment above, checked against the library: a manager with
 * one rule for the pattern, which refuses, answers false for a channel it ties
 * to the pattern and true for any other (the library lets those through).
 */
const WORDS = ['chat', 'shops', 'x', '', 'a.b']

// Every channel of 1 to 5 segments drawn from a few words that matter, empty ones included.
function channelsOf(segments: number): string[][] {
  if (segments === 0) return [[]]
  return channelsOf(segments - 1).flatMap((head) => WORDS.map((word) => [...head, word]))
}

test.group('T-SHOP-013 matchesLiveChannel and Transmit’s own matcher', () => {
  test('T-SHOP-013 every channel matchesLiveChannel accepts is one Transmit ties to the pattern', async ({
    assert,
  }) => {
    const channels = [1, 2, 3, 4, 5].flatMap((count) => channelsOf(count).map((c) => c.join('/')))
    const Manager = transmit.getManager().constructor as new () => ReturnType<
      typeof transmit.getManager
    >
    for (const pattern of [SHOP, 'chat/:kind/x', 'chat/shops/x']) {
      const manager = new Manager()
      manager.authorize(pattern, () => false)
      let accepted = 0
      for (const channel of channels) {
        if (!matchesLiveChannel(channel, pattern)) continue
        accepted += 1
        const tied = !(await manager.verifyAccess(channel, {} as never))
        assert.isTrue(tied, `${pattern} accepts ${JSON.stringify(channel)}`)
      }
      assert.isAbove(accepted, 0, pattern)
    }
  })
})

test.group('T-SHOP-013 liveChannelPatternsOverlap', () => {
  test('T-SHOP-013 {a} and {b}: overlap is {overlap}')
    .with([
      // Every position is equal, or one side is a param: a channel `chat/shops/x` is of both.
      { a: 'chat/shops/:shopId', b: 'chat/:kind/x', overlap: true },
      { a: 'chat/shops/:id', b: 'chat/shops/:other', overlap: true },
      { a: 'chat/shops/:id', b: 'chat/shops/:id', overlap: true },
      { a: 'chat/shops/x', b: 'chat/shops/x', overlap: true },
      { a: 'chat/:a/:b', b: 'chat/shops/x', overlap: true },
      // `shops` is not `conversations`, and no side is a param there.
      { a: 'chat/shops/:id', b: 'chat/conversations/:id', overlap: false },
      { a: 'chat/shops/x', b: 'chat/shops/y', overlap: false },
      { a: 'chat/shops/:id', b: 'mail/:kind/:id', overlap: false },
      // Different numbers of segments never overlap, however many params there are.
      { a: 'chat/shops/:id', b: 'chat/shops/:id/x', overlap: false },
      { a: 'chat/:a', b: 'chat/:a/:b', overlap: false },
    ])
    .run(({ assert }, { a, b, overlap }) => {
      assert.equal(liveChannelPatternsOverlap(a, b), overlap)
      // Overlap is symmetric.
      assert.equal(liveChannelPatternsOverlap(b, a), overlap)
    })

  test('T-SHOP-013 a table of patterns that do not overlap is accepted', ({ assert }) => {
    assert.doesNotThrow(() => assertLiveChannelPatternsDisjoint([]))
    assert.doesNotThrow(() => assertLiveChannelPatternsDisjoint([SHOP]))
    assert.doesNotThrow(() =>
      assertLiveChannelPatternsDisjoint([SHOP, 'chat/conversations/:conversationId'])
    )
  })

  test('T-SHOP-013 a table with two overlapping patterns throws InvariantViolation naming both', ({
    assert,
  }) => {
    assert.throws(
      () => assertLiveChannelPatternsDisjoint([SHOP, 'chat/conversations/:id', 'chat/:kind/x']),
      InvariantViolation,
      /"chat\/shops\/:shopId" and "chat\/:kind\/x"/
    )
  })
})

const CONVERSATION = 'chat/conversations/:conversationId'

// A rule that refuses everyone: registered, it would show as `false` where the library finds no rule `true`.
const refuse = () => Promise.resolve(false)

test.group('T-SHOP-018 the rule table', () => {
  test('T-SHOP-018 LIVE_CHANNEL_RULES holds the shop inbox and the conversation, disjoint and readable', ({
    assert,
  }) => {
    const patterns = LIVE_CHANNEL_RULES.map((rule) => rule.pattern)
    assert.sameMembers(patterns, [SHOP, CONVERSATION])
    assert.equal(SHOP_INBOX_CHANNEL, SHOP)
    assert.equal(CONVERSATION_CHANNEL, CONVERSATION)
    for (const pattern of patterns) {
      assert.doesNotThrow(() => assertLiveChannelPattern(pattern))
    }
    assert.doesNotThrow(() => assertLiveChannelPatternsDisjoint(patterns))
    // A rule is a function the library can call.
    for (const rule of LIVE_CHANNEL_RULES) assert.isFunction(rule.authorise, rule.pattern)
  })

  test('T-SHOP-018 registerLiveChannelRules with two overlapping patterns throws and registers neither', async ({
    assert,
  }) => {
    const rules = [
      { pattern: 'overlap/shops/:shopId', authorise: refuse },
      { pattern: 'overlap/:kind/x', authorise: refuse },
    ]
    assert.throws(
      () => registerLiveChannelRules(rules),
      InvariantViolation,
      /"overlap\/shops\/:shopId" and "overlap\/:kind\/x"/
    )
    // The library lets a channel through when no rule ties it: a rule left registered would answer false.
    const manager = transmit.getManager()
    for (const channel of ['overlap/shops/x', 'overlap/other/x']) {
      assert.isTrue(await manager.verifyAccess(channel, {} as never), channel)
    }
  })

  test('T-SHOP-018 registerLiveChannelRules with a pattern it cannot read throws and registers none, the readable ones included', async ({
    assert,
  }) => {
    const rules = [
      { pattern: 'unreadable/:id', authorise: refuse },
      { pattern: 'unreadable/other/*', authorise: refuse },
    ]
    assert.throws(() => registerLiveChannelRules(rules), InvariantViolation, /unreadable\/other/)
    const manager = transmit.getManager()
    assert.isTrue(await manager.verifyAccess('unreadable/x', {} as never))
    assert.isTrue(await manager.verifyAccess('unreadable/other/x', {} as never))
  })
})

test.group('T-SHOP-018 assertLiveChannelPattern', () => {
  test('T-SHOP-018 {pattern} is a pattern matchesLiveChannel can read')
    .with([
      { pattern: 'chat/shops/:shopId' },
      { pattern: 'chat/conversations/:conversationId' },
      { pattern: 'ping/all' },
      { pattern: 'a/:x/b-c_d/:y' },
    ])
    .run(({ assert }, { pattern }) => {
      assert.doesNotThrow(() => assertLiveChannelPattern(pattern))
      // And it matches a channel of its own shape, so reading it is not a vacuous pass.
      const channel = pattern
        .split('/')
        .map((part) => (part.startsWith(':') ? 'x' : part))
        .join('/')
      assert.isTrue(matchesLiveChannel(channel, pattern), channel)
    })

  test('T-SHOP-018 {label} is refused with InvariantViolation, naming the pattern')
    .with([
      { label: 'a wildcard', pattern: 'chat/*' },
      { label: 'an empty last segment', pattern: 'chat/shops/' },
      { label: 'a leading slash', pattern: '/chat/shops/:id' },
      { label: 'an empty segment', pattern: 'chat//x' },
      { label: 'a param with a suffix', pattern: 'chat/:id.json' },
      { label: 'an optional param', pattern: 'chat/shops/:shopId?' },
      { label: 'a param with no name', pattern: 'chat/:' },
      { label: 'no text', pattern: '' },
    ])
    .run(({ assert }, { pattern }) => {
      // The message names the pattern it refused, in quotes, so an empty one shows as "".
      assert.throws(
        () => assertLiveChannelPattern(pattern),
        InvariantViolation,
        `live channel pattern "${pattern}"`
      )
      // A pattern it refuses is one `matchesLiveChannel` reads as matching nothing.
      assert.isFalse(matchesLiveChannel(pattern, pattern))
      assert.isFalse(matchesLiveChannel('chat/shops/x', pattern))
    })
})

test.group('T-SHOP-018 errorLogFields', () => {
  test('T-SHOP-018 an error gives its class and a string code as sql_state, and nothing else', ({
    assert,
  }) => {
    class PgFailure extends Error {
      code = '57P01'
    }
    assert.deepEqual(errorLogFields(new Error('a')), { error_class: 'Error', sql_state: null })
    assert.deepEqual(errorLogFields(new TypeError('a')), {
      error_class: 'TypeError',
      sql_state: null,
    })
    assert.deepEqual(errorLogFields(new PgFailure('could not connect to 10.0.0.7')), {
      error_class: 'PgFailure',
      sql_state: '57P01',
    })
    assert.deepEqual(errorLogFields(Object.assign(new Error('a'), { code: 'ECONNREFUSED' })), {
      error_class: 'Error',
      sql_state: 'ECONNREFUSED',
    })
  })

  test('T-SHOP-018 a code that is not text is no sql_state, and the message is never a member', ({
    assert,
  }) => {
    for (const code of [42, null, undefined, {}, ['23505'], true]) {
      const fields = errorLogFields(Object.assign(new Error('a value: ram@example.com'), { code }))
      assert.deepEqual(fields, { error_class: 'Error', sql_state: null }, JSON.stringify(code))
    }
    const fields = errorLogFields(
      Object.assign(new Error('key (email)=(ram@example.com) already exists'), { code: '23505' })
    )
    assert.deepEqual(Object.keys(fields).sort(), ['error_class', 'sql_state'])
    assert.notInclude(JSON.stringify(fields), 'ram@example.com')
  })

  test('T-SHOP-018 {label} thrown gives its type, and a string code only when it has one')
    .with([
      { label: 'a string', thrown: 'boom', type: 'string', state: null },
      { label: 'a number', thrown: 7, type: 'number', state: null },
      { label: 'undefined', thrown: undefined, type: 'undefined', state: null },
      { label: 'null', thrown: null, type: 'object', state: null },
      {
        label: 'a plain object with a string code',
        thrown: { code: '40001' },
        type: 'object',
        state: '40001',
      },
      {
        label: 'a plain object with no code',
        thrown: { message: 'x' },
        type: 'object',
        state: null,
      },
    ])
    .run(({ assert }, { thrown, type, state }) => {
      assert.deepEqual(errorLogFields(thrown), { error_class: type, sql_state: state })
    })
})
