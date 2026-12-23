import { test } from '@japa/runner'
import { Container } from '@adonisjs/core/container'
import { Secret } from '@adonisjs/core/helpers'
import type { Logger } from '@adonisjs/core/logger'
import app from '@adonisjs/core/services/app'
import type { ApplicationService, ContainerBindings } from '@adonisjs/core/types'
import { NestSMS } from '@harublank0-0/nest-sms-sdk'
import { runtime } from '#config/runtime'
import { sms } from '#config/sms'
import { ProviderCallInsideTransaction } from '#exceptions/programming_errors'
import { SmsNotSent, SmsSender, type SmsMessage } from '#modules/platform/ports/sms_sender'
import { NestSmsSender } from '#modules/platform/providers/nest_sms_sender'
import { withTx } from '#modules/platform/tx'
import PortsProvider from '#providers/ports_provider'

/*
 * The `SmsSender` port and its Nest SMS adapter (docs/03 §11.5). The adapter
 * runs the real SDK with its `fetch` replaced, so no test reaches the network.
 * - T-ARCH-003, its text case: the adapter throws inside a transaction;
 * - T-NOT-012, the adapter part: a number that is not on the test list, or that
 *   Nest cannot text, is never handed to the SDK; and the sender that a process
 *   is given at start lets every number through in production alone;
 * - T-NOT-011, the adapter part: what an answer, a refused connection and a
 *   silence become, and the log line holds no number, text or key.
 * The whole table of answers is tests/unit/platform/sms_failure.spec.ts.
 */

const NUMBER = '+9779841234567'
const KEY = 'test-key-that-must-not-be-logged'
const MESSAGE: SmsMessage = {
  toE164: NUMBER,
  text: 'DripNepal: we got your order DN-4K7Q2M9.',
  template: 'order.placed.sms',
}
const CTX = { requestId: 'req-1', timeoutMs: 5000 }

type Line = { level: string; fields: Record<string, unknown>; message: string }
type FakeFetch = (url: string, init?: RequestInit) => Promise<Response>

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const accepted = (data: Record<string, unknown> = {}) =>
  json(200, { success: true, data: { message_id: 'msg-1', total_accepted: 1, ...data } })

// The adapter over the real SDK, with `answer` in place of the network.
function adapter(
  answer: FakeFetch,
  options: { allowed?: ReadonlySet<string> | null; timeoutMs?: number } = {}
) {
  const requests: { url: string; body: Record<string, unknown> }[] = []
  const lines: Line[] = []
  const at = (level: string) => (fields: Record<string, unknown>, message: string) =>
    lines.push({ level, fields, message })
  const client = NestSMS.createClient({
    apiKey: KEY,
    baseUrl: 'https://sms.example.test',
    timeoutMs: options.timeoutMs ?? 5000,
    fetch: (url, init) => {
      requests.push({ url, body: JSON.parse(String(init?.body)) })
      return answer(url, init)
    },
  })
  const sender = new NestSmsSender(
    client,
    { info: at('info'), warn: at('warn') } as unknown as Logger,
    options.allowed === undefined ? null : options.allowed
  )
  return { sender, requests, lines }
}

async function failureOf(promise: Promise<unknown>) {
  const error = await promise.then(
    () => null,
    (e) => e
  )
  if (!(error instanceof SmsNotSent)) throw new Error(`expected SmsNotSent, got ${error}`)
  return { kind: error.kind, reason: error.reason, message: error.message }
}

// Neither a line nor a thrown message may hold the number, the words or the key.
const SECRETS = ['9841234567', MESSAGE.text, KEY]

test.group('T-ARCH-003 text adapter and transactions', () => {
  test('T-ARCH-003 the bound SmsSender refuses to send inside a transaction', async ({
    assert,
  }) => {
    const sender = await app.container.make(SmsSender)
    const error = await withTx(() => sender.send(MESSAGE, CTX)).then(
      () => null,
      (e) => e
    )
    assert.instanceOf(error, ProviderCallInsideTransaction)
  })

  test('T-ARCH-003 the Nest adapter refuses before any call inside a transaction', async ({
    assert,
  }) => {
    const { sender, requests } = adapter(async () => accepted())
    const error = await withTx(() => sender.send(MESSAGE, CTX)).then(
      () => null,
      (e) => e
    )
    assert.instanceOf(error, ProviderCallInsideTransaction)
    assert.lengthOf(requests, 0)
  })
})

test.group('T-NOT-012 numbers the adapter never texts', () => {
  test('T-NOT-012 {label} is refused as {reason} with no call')
    .with([
      {
        label: 'a number that is not on the test list',
        toE164: NUMBER,
        allowed: new Set(['+9779800000000']),
        reason: 'not_on_test_list',
      },
      {
        label: 'any number with an empty test list',
        toE164: NUMBER,
        allowed: new Set<string>(),
        reason: 'not_on_test_list',
      },
      {
        label: 'a 96 number',
        toE164: '+9779611234567',
        allowed: null,
        reason: 'number_not_supported',
      },
    ])
    .run(async ({ assert }, { toE164, allowed, reason }) => {
      const { sender, requests, lines } = adapter(async () => accepted(), { allowed })
      const failure = await failureOf(sender.send({ ...MESSAGE, toE164 }, CTX))
      assert.include(failure, { kind: 'refused', reason })
      assert.lengthOf(requests, 0)
      assert.lengthOf(lines, 1)
      assert.notInclude(JSON.stringify([lines, failure]), toE164.slice(4))
    })

  test('T-NOT-012 a number on the test list, and any number without a list, is sent', async ({
    assert,
  }) => {
    for (const allowed of [new Set([NUMBER]), null]) {
      const { sender, requests } = adapter(async () => accepted(), { allowed })
      const sent = await sender.send(MESSAGE, CTX)
      assert.deepEqual(sent, { providerMessageId: 'msg-1' })
      assert.lengthOf(requests, 1)
      assert.equal(requests[0].url, 'https://sms.example.test/api/v2/sms/send')
      assert.deepEqual(requests[0].body, {
        to: '9841234567',
        message: MESSAGE.text,
        message_type: 'transactional',
      })
    }
  })
})

test.group('T-NOT-011 the text adapter', () => {
  test('T-NOT-011 a success takes the batch ID when there is no message ID, and logs no number, words or key', async ({
    assert,
  }) => {
    const { sender, lines } = adapter(async () =>
      json(200, { success: true, data: { batch_id: 'batch-7' } })
    )
    assert.deepEqual(await sender.send(MESSAGE, CTX), { providerMessageId: 'batch-7' })
    assert.lengthOf(lines, 1)
    assert.equal(lines[0].message, 'provider.call')
    assert.include(lines[0].fields, {
      provider: 'nest_sms',
      operation: 'send',
      template: MESSAGE.template,
      outcome: 'sent',
      request_id: 'req-1',
    })
    for (const secret of SECRETS) assert.notInclude(JSON.stringify(lines), secret)
  })

  test('T-NOT-011 a success that names {label} is refused')
    .with([
      { label: 'nothing accepted', data: { total_accepted: 0 } },
      {
        label: 'a skipped number',
        data: { skipped_numbers: [{ phone: '9841234567', reason: 'x' }] },
      },
      { label: 'an invalid recipient', data: { invalid_recipients: 1 } },
    ])
    .run(async ({ assert }, { data }) => {
      const { sender, lines } = adapter(async () => accepted(data))
      const failure = await failureOf(sender.send(MESSAGE, CTX))
      assert.include(failure, { kind: 'refused', reason: 'number_refused' })
      assert.notInclude(JSON.stringify(lines), '9841234567')
    })

  test('T-NOT-011 a refused connection is retryable; a connection that broke is in doubt', async ({
    assert,
  }) => {
    const broken = (code: string, syscall: string) =>
      adapter(async () => {
        throw new TypeError('fetch failed', { cause: { code, syscall } })
      }).sender.send(MESSAGE, CTX)
    assert.include(await failureOf(broken('ECONNREFUSED', 'connect')), {
      kind: 'retryable',
      reason: 'connection_failed',
    })
    assert.include(await failureOf(broken('ECONNRESET', 'read')), {
      kind: 'in_doubt',
      reason: 'network_error',
    })
  })

  test('T-NOT-011 a silence past the time limit is in doubt, whichever limit ends it', async ({
    assert,
  }) => {
    const silent: FakeFetch = (_url, init) =>
      new Promise<Response>((_, reject) => {
        init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason))
      })
    const ours = adapter(silent)
    assert.include(await failureOf(ours.sender.send(MESSAGE, { requestId: null, timeoutMs: 20 })), {
      kind: 'in_doubt',
      reason: 'aborted',
    })
    const theirs = adapter(silent, { timeoutMs: 20 })
    assert.include(await failureOf(theirs.sender.send(MESSAGE, CTX)), {
      kind: 'in_doubt',
      reason: 'timeout',
    })
  })

  test("T-NOT-011 a refusal keeps Nest's words, which can quote the number, out of the line and the error", async ({
    assert,
  }) => {
    const { sender, lines } = adapter(async () =>
      json(400, {
        success: false,
        code: 'VALIDATION_ERROR',
        error: `bad number 9841234567 for ${MESSAGE.text}`,
      })
    )
    const failure = await failureOf(sender.send(MESSAGE, CTX))
    assert.include(failure, { kind: 'refused', reason: 'validation_error' })
    for (const secret of SECRETS) assert.notInclude(JSON.stringify([lines, failure]), secret)
  })
})

/*
 * The sender that `providers/ports_provider.ts` binds at start in the environment `appEnv`, with
 * the network replaced. `nest` null is a process without a key.
 */
async function boundSender(
  appEnv: typeof runtime.appEnv,
  options: { nest: boolean; testNumbers?: ReadonlySet<string> },
  send: (sender: SmsSender, requests: string[]) => Promise<void>
) {
  const before = { appEnv: runtime.appEnv, ...sms, fetch: globalThis.fetch }
  const requests: string[] = []
  try {
    runtime.appEnv = appEnv
    sms.nest = options.nest
      ? { apiKey: new Secret(KEY), baseUrl: 'https://sms.example.test' }
      : null
    sms.testNumbers = options.testNumbers ?? new Set()
    globalThis.fetch = async (url) => {
      requests.push(String(url))
      return accepted()
    }
    const container = new Container<ContainerBindings>()
    const quiet = { info: () => {}, warn: () => {} } as unknown as ContainerBindings['logger']
    container.bindValue('logger', quiet)
    new PortsProvider({ container } as unknown as ApplicationService).register()
    await send(await container.make(SmsSender), requests)
  } finally {
    runtime.appEnv = before.appEnv
    sms.nest = before.nest
    sms.testNumbers = before.testNumbers
    globalThis.fetch = before.fetch
  }
}

test.group('T-NOT-012 the sender a process is given at start', () => {
  test('T-NOT-012 in {$self} a number that is not on the test list is refused with no call')
    .with(['development', 'test', 'staging'] as const)
    .run(async ({ assert }, appEnv) => {
      const testNumbers = new Set(['+9779800000000'])
      await boundSender(appEnv, { nest: true, testNumbers }, async (sender, requests) => {
        assert.include(await failureOf(sender.send(MESSAGE, CTX)), {
          kind: 'refused',
          reason: 'not_on_test_list',
        })
        assert.lengthOf(requests, 0)
        await sender.send({ ...MESSAGE, toE164: '+9779800000000' }, CTX)
        assert.lengthOf(requests, 1)
      })
    })

  test('T-NOT-012 in production every number that Nest can text is texted', async ({ assert }) => {
    await boundSender('production', { nest: true }, async (sender, requests) => {
      assert.deepEqual(await sender.send(MESSAGE, CTX), { providerMessageId: 'msg-1' })
      assert.lengthOf(requests, 1)
    })
  })

  test('T-NOT-011 without a key every send is retryable, not_configured, with no call', async ({
    assert,
  }) => {
    await boundSender('production', { nest: false }, async (sender, requests) => {
      assert.include(await failureOf(sender.send(MESSAGE, CTX)), {
        kind: 'retryable',
        reason: 'not_configured',
      })
      assert.lengthOf(requests, 0)
    })
  })
})
