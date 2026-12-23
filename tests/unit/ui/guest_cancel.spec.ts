import { test } from '@japa/runner'
import type { Problem } from '#shared/api/problem'
import { cancelAsGuest } from '#shared/ui/guest_cancel'

/*
 * T-UI-089: a guest's "Cancel order" after their session ended (docs/08 §8.3), against a server that
 * answers as `cancelTrackedShopOrder` and `lookupOrder` do (T-ORD-114 tests those): a cancel needs a
 * live token, then an order that the session lists, then the order's number; a lookup with the right
 * number lists the order.
 */
const RIGHT = '+9779841234567'
const WRONG = '+9779841234568'

class Refused extends Error {
  constructor(readonly problem: Problem) {
    super(problem.code)
  }
}
const refuse = (code: Problem['code'], status: number): never => {
  throw new Refused({ type: 'about:blank', title: code, status, code } as Problem)
}

function browser(session: { token: boolean; listed: boolean }) {
  const calls: string[] = []
  const press = (phone: string) =>
    cancelAsGuest(
      async () => {
        calls.push('cancel')
        if (!session.token) {
          session.token = true
          return refuse('FORBIDDEN', 403)
        }
        if (!session.listed || phone !== RIGHT) return refuse('NOT_FOUND', 404)
        return 'cancelled'
      },
      {
        problemOf: (error) => (error instanceof Refused ? error.problem : null),
        lookUp: async () => {
          calls.push('lookup')
          if (lookupAnswer) refuse(lookupAnswer.code, lookupAnswer.status)
          if (phone !== RIGHT) refuse('NOT_FOUND', 404)
          session.listed = true
        },
      }
    )()
  let lookupAnswer: { code: Problem['code']; status: number } | null = null
  return {
    calls,
    press,
    limitLookups: () => {
      lookupAnswer = { code: 'RATE_LIMITED', status: 429 }
    },
  }
}

const codeOf = async (pressed: Promise<unknown>) => {
  try {
    return await pressed
  } catch (error) {
    return error instanceof Refused ? error.problem.code : error
  }
}

test.group('A guest’s cancel after the session ended', () => {
  test('T-UI-089 a session that lists the order: one call, no lookup', async ({ assert }) => {
    const page = browser({ token: true, listed: true })
    assert.equal(await page.press(RIGHT), 'cancelled')
    assert.deepEqual(page.calls, ['cancel'])
  })

  test('T-UI-089 the first call since the session ended', async ({ assert }) => {
    const page = browser({ token: false, listed: false })
    assert.equal(await page.press(RIGHT), 'cancelled')
    assert.deepEqual(page.calls, ['cancel', 'lookup', 'cancel'])
  })

  test('T-UI-089 a mistyped number first, then the right one', async ({ assert }) => {
    const page = browser({ token: false, listed: false })
    assert.equal(await codeOf(page.press(WRONG)), 'NOT_FOUND')
    assert.equal(await page.press(RIGHT), 'cancelled')
  })

  test('T-UI-089 the chat or another tab brought the new session first', async ({ assert }) => {
    const page = browser({ token: true, listed: false })
    assert.equal(await page.press(RIGHT), 'cancelled')
    assert.deepEqual(page.calls, ['cancel', 'lookup', 'cancel'])
  })

  test('T-UI-089 a wrong number is a wrong number, with one lookup for the press', async ({
    assert,
  }) => {
    const page = browser({ token: true, listed: true })
    assert.equal(await codeOf(page.press(WRONG)), 'NOT_FOUND')
    assert.deepEqual(page.calls, ['cancel', 'lookup'])
  })

  test('T-UI-089 a lookup over its limit is a wait, not a wrong number', async ({ assert }) => {
    const page = browser({ token: true, listed: false })
    page.limitLookups()
    assert.equal(await codeOf(page.press(RIGHT)), 'RATE_LIMITED')
  })

  test('T-UI-089 a lost answer, or any other refusal, is not sent again', async ({ assert }) => {
    for (const failure of [new Error('network'), new Refused({ code: 'CONFLICT' } as Problem)]) {
      const calls: string[] = []
      const pressed = cancelAsGuest(
        async () => {
          calls.push('cancel')
          throw failure
        },
        {
          problemOf: (error) => (error instanceof Refused ? error.problem : null),
          lookUp: async () => calls.push('lookup'),
        }
      )()
      assert.strictEqual(await pressed.catch((error: unknown) => error), failure)
      assert.deepEqual(calls, ['cancel'])
    }
  })
})
