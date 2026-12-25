import { test } from '@japa/runner'
import { forCourier } from '#modules/logistics/providers/courier_provider'
import {
  isNcmCancelComment,
  NCM_CAPABILITIES,
  NCM_RATE_TIMEOUT_MS,
  NcmCourierProvider,
  ncmCallbackKeyEvent,
  ncmErrorFields,
} from '#modules/logistics/providers/ncm'
import type {
  CourierAccount,
  CourierBookingRequest,
  CourierRateRequest,
} from '#modules/logistics/providers/courier_provider'

/*
 * T-FUL-109: the Nepal Can Move adapter's contract, on recorded synthetic
 * responses shaped like NCM's API document v2 (VX-16: not yet checked
 * against NCM). No request leaves the process: `fetch` is a fake.
 */

const TOKEN = 'synthetic-token-0000000000000000000000'
const RECIPIENT = {
  name: 'Synthetic Customer',
  phone: '+9779800000001',
  secondaryPhone: null,
  address: 'Example Tole, Ward 1',
}
// The number as NCM's document writes one: ten digits.
const DIGITS = '9800000001'
const SECRETS = [TOKEN, RECIPIENT.name, DIGITS, RECIPIENT.address]

const account: CourierAccount = {
  id: '0193a000-0000-7000-8000-000000000001',
  environment: 'sandbox',
  credentials: async () => ({ token: TOKEN }),
}

function bookingRequest(overrides: Partial<CourierBookingRequest> = {}): CourierBookingRequest {
  return {
    merchantReference: 'DN-4K7Q2M9-1-S1',
    serviceCode: 'Door2Door',
    codAmountMinor: 150000,
    originBranchName: 'TINKUNE',
    destinationBranchName: 'POKHARA',
    recipient: RECIPIENT,
    packageDescription: '1 x Example item',
    instructions: null,
    weightGrams: 1500,
    ...overrides,
  }
}

function rateRequest(overrides: Partial<CourierRateRequest> = {}): CourierRateRequest {
  return {
    originBranchName: 'TINKUNE',
    destinationBranchName: 'POKHARA',
    serviceCode: 'Door2Door',
    ...overrides,
  }
}

interface Sent {
  url: string
  method: string
  headers: Record<string, string>
  body: unknown
  redirect: RequestInit['redirect']
}

type Answer = { status: number; body: string } | Error | 'hang' | 'break_body'

function fakeNcm(answers: Answer[], timeoutMs?: number) {
  const sent: Sent[] = []
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    sent.push({
      url: String(input),
      method: init?.method ?? 'GET',
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
      redirect: init?.redirect,
    })
    const answer = answers.shift()
    if (answer === undefined) throw new Error('no answer recorded')
    if (answer === 'hang') {
      // Like a server that never answers: only the adapter's own signal ends it.
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal!.reason))
      })
    }
    if (answer === 'break_body') {
      const body = new ReadableStream({
        start(controller) {
          controller.error(new TypeError('terminated'))
        },
      })
      return new Response(body, { status: 200 })
    }
    if (answer instanceof Error) throw answer
    return new Response(answer.body, { status: answer.status })
  }) as typeof globalThis.fetch
  const ncm = new NcmCourierProvider({
    baseUrls: { sandbox: 'https://demo.example.test', production: null },
    fetch,
    timeoutMs,
  })
  return { ncm, sent }
}

const json = (status: number, body: unknown) => ({ status, body: JSON.stringify(body) })

function timeoutError() {
  return new DOMException('The operation was aborted due to timeout', 'TimeoutError')
}

function causeError(code: string) {
  return Object.assign(new TypeError('fetch failed'), { cause: { code } })
}

// Nothing the adapter returns may carry the token or what DripNepal sent about the recipient.
function assertNoSecrets(assert: { notInclude: (a: string, b: string) => void }, value: unknown) {
  const serialised = JSON.stringify(value)
  for (const secret of SECRETS) assert.notInclude(serialised, secret)
}

test.group('T-FUL-109 NCM adapter: booking', () => {
  test('a booking succeeds and sends NCM its documented fields as strings', async ({ assert }) => {
    const { ncm, sent } = fakeNcm([
      json(200, { Message: 'Order Successfully Created', orderid: 1001 }),
    ])
    const outcome = await ncm.book(account, bookingRequest())

    assert.deepEqual(outcome, { outcome: 'succeeded', externalShipmentId: '1001' })
    assert.lengthOf(sent, 1)
    assert.equal(sent[0].method, 'POST')
    assert.equal(sent[0].url, 'https://demo.example.test/api/v1/order/create')
    assert.equal(sent[0].headers.Authorization, `Token ${TOKEN}`)
    // A redirect could carry the token to another host (docs/07 TM-13).
    assert.equal(sent[0].redirect, 'error')
    assert.deepEqual(sent[0].body, {
      name: RECIPIENT.name,
      phone: DIGITS,
      phone2: '',
      cod_charge: '1500.00',
      address: RECIPIENT.address,
      fbranch: 'TINKUNE',
      branch: 'POKHARA',
      vref_id: 'DN4K7Q2M91S1',
      delivery_type: 'Door2Door',
      package: '1 x Example item',
      weight: '1.5',
    })
  })

  test('vref_id is the merchant reference without its hyphens, at most 15 characters (OD-61)', async ({
    assert,
  }) => {
    const { ncm, sent } = fakeNcm([json(200, { orderid: 1002 })])
    await ncm.book(account, bookingRequest({ merchantReference: 'DN-4K7Q2M9-12-S10' }))
    const vref = (sent[0].body as Record<string, string>).vref_id
    assert.equal(vref, 'DN4K7Q2M912S10')
    assert.isAtMost(vref.length, 15)
  })

  test('a reference longer than 15 characters without hyphens is refused before any call', async ({
    assert,
  }) => {
    const { ncm, sent } = fakeNcm([])
    const outcome = await ncm.book(
      account,
      bookingRequest({ merchantReference: 'DN-4K7Q2M9-12-S10-EXTRA' })
    )
    assert.deepEqual(outcome, {
      outcome: 'refused',
      error: { code: 'invalid_request', httpStatus: null, fields: ['vref_id'], retryable: false },
    })
    assert.lengthOf(sent, 0)
  })

  test('field errors are a refusal with the field names only', async ({ assert }) => {
    const { ncm } = fakeNcm([
      json(400, {
        Error: { phone: `Invalid Phone Number ${RECIPIENT.phone}`, branch: 'Invalid Branch' },
      }),
    ])
    const outcome = await ncm.book(account, bookingRequest())
    assert.equal(outcome.outcome, 'refused')
    if (outcome.outcome !== 'refused') return
    assert.equal(outcome.error.code, 'invalid_phone')
    assert.equal(outcome.error.httpStatus, 400)
    assert.deepEqual(outcome.error.fields, ['phone', 'branch'])
    assert.notInclude(JSON.stringify(outcome), 'Invalid Phone Number')
    assertNoSecrets(assert, outcome)
  })

  test('a field error keyed by personal data or a prototype name stays generic', async ({
    assert,
  }) => {
    const { ncm } = fakeNcm([
      json(400, { Error: { [RECIPIENT.phone]: 'x', [RECIPIENT.name]: 'y', constructor: 'z' } }),
    ])
    const outcome = await ncm.book(account, bookingRequest())
    assert.equal(outcome.outcome, 'refused')
    if (outcome.outcome !== 'refused') return
    assert.equal(outcome.error.code, 'invalid_request')
    assert.deepEqual(outcome.error.fields, ['other'])
    assertNoSecrets(assert, outcome)
  })

  test('{name}')
    .with([
      {
        name: '400 with the detail shape is a refusal',
        answer: json(400, { detail: `bad ${RECIPIENT.address}` }),
        outcome: 'refused',
        code: 'invalid_request',
      },
      {
        name: '401 is a refusal: the credentials are wrong',
        answer: json(401, { detail: 'Invalid token.' }),
        outcome: 'refused',
        code: 'auth_failed',
      },
      {
        name: '403 is a refusal',
        answer: json(403, { detail: `Forbidden ${TOKEN}` }),
        outcome: 'refused',
        code: 'auth_failed',
      },
      {
        name: '404 is a refusal',
        answer: json(404, { detail: 'Not found.' }),
        outcome: 'refused',
        code: 'not_found',
      },
      {
        name: '429 is a refusal that may be retried later',
        answer: json(429, { detail: 'Request was throttled.' }),
        outcome: 'refused',
        code: 'rate_limited',
      },
      {
        name: '408 from a proxy is unknown',
        answer: json(408, {}),
        outcome: 'unknown',
        code: 'courier_error',
      },
      {
        name: '409 is unknown',
        answer: json(409, {}),
        outcome: 'unknown',
        code: 'courier_error',
      },
      {
        name: '500 is unknown: NCM may have stored it',
        answer: json(500, { detail: `Server Error ${RECIPIENT.name}` }),
        outcome: 'unknown',
        code: 'courier_error',
      },
      {
        name: 'an HTML 502 from a proxy is unknown',
        answer: { status: 502, body: `<html>${RECIPIENT.phone}</html>` },
        outcome: 'unknown',
        code: 'courier_error',
      },
      {
        name: 'a 200 without an order ID is unknown',
        answer: json(200, { Message: 'Order Successfully Created' }),
        outcome: 'unknown',
        code: 'unexpected_response',
      },
      {
        name: 'a 200 with a non-integer order ID is unknown',
        answer: json(200, { orderid: '10.5' }),
        outcome: 'unknown',
        code: 'unexpected_response',
      },
      {
        name: 'a 200 that is not JSON is unknown',
        answer: { status: 200, body: '<html>ok</html>' },
        outcome: 'unknown',
        code: 'unexpected_response',
      },
      {
        name: 'a body that breaks while read is unknown',
        answer: 'break_body',
        outcome: 'unknown',
        code: 'courier_error',
      },
      { name: 'a timeout is unknown', answer: timeoutError(), outcome: 'unknown', code: 'timeout' },
      {
        name: 'a connection that drops after sending is unknown',
        answer: causeError('UND_ERR_SOCKET'),
        outcome: 'unknown',
        code: 'courier_error',
      },
      {
        name: 'a refused connection is a refusal: nothing was sent',
        answer: causeError('ECONNREFUSED'),
        outcome: 'refused',
        code: 'connection_failed',
      },
      {
        name: 'an unreachable host is a refusal',
        answer: causeError('EHOSTUNREACH'),
        outcome: 'refused',
        code: 'connection_failed',
      },
      {
        name: 'a refused TLS certificate is a refusal',
        answer: causeError('CERT_HAS_EXPIRED'),
        outcome: 'refused',
        code: 'connection_failed',
      },
    ] as { name: string; answer: Answer; outcome: string; code: string }[])
    .run(async ({ assert }, row) => {
      const { ncm, sent } = fakeNcm([row.answer])
      const outcome = await ncm.book(account, bookingRequest())
      assert.equal(outcome.outcome, row.outcome)
      if (outcome.outcome === 'succeeded') return
      assert.equal(outcome.error.code, row.code)
      // The adapter never retries a booking by itself (05 §6.3, `reference_lookup` false).
      assert.lengthOf(sent, 1)
      assertNoSecrets(assert, outcome)
    })

  test("the adapter's own timeout ends a call that never answers", async ({ assert }) => {
    const { ncm } = fakeNcm(['hang'], 50)
    const outcome = await ncm.book(account, bookingRequest())
    assert.equal(outcome.outcome, 'unknown')
    if (outcome.outcome === 'succeeded') return
    assert.equal(outcome.error.code, 'timeout')
  })

  test('nothing is sent without both branches, or with a bad COD amount', async ({ assert }) => {
    const { ncm, sent } = fakeNcm([])
    const noBranch = await ncm.book(account, bookingRequest({ destinationBranchName: null }))
    assert.deepEqual(noBranch, {
      outcome: 'refused',
      error: { code: 'invalid_branch', httpStatus: null, fields: ['branch'], retryable: false },
    })
    for (const codAmountMinor of [-1, 1.5]) {
      const outcome = await ncm.book(account, bookingRequest({ codAmountMinor }))
      assert.equal(outcome.outcome, 'refused')
    }
    assert.lengthOf(sent, 0)
  })

  test('nothing is sent when the credentials cannot be read or are not a header value', async ({
    assert,
  }) => {
    const { ncm, sent } = fakeNcm([])
    const broken: CourierAccount = {
      ...account,
      credentials: async () => {
        throw new Error('decrypt failed')
      },
    }
    const badToken: CourierAccount = { ...account, credentials: async () => ({ token: 'a\nb c' }) }
    for (const which of [broken, badToken]) {
      const outcome = await ncm.book(which, bookingRequest())
      assert.equal(outcome.outcome, 'refused')
      if (outcome.outcome !== 'refused') return
      // A local failure never marks the courier account invalid (04a §9.13).
      assert.equal(outcome.error.code, 'credentials_unavailable')
    }
    assert.lengthOf(sent, 0)
  })

  test('a production account is refused while NCM has no production host', async ({ assert }) => {
    const { ncm, sent } = fakeNcm([])
    const outcome = await ncm.book({ ...account, environment: 'production' }, bookingRequest())
    assert.deepEqual(outcome, {
      outcome: 'refused',
      error: { code: 'not_configured', httpStatus: null, fields: [], retryable: false },
    })
    assert.lengthOf(sent, 0)
  })

  test('a base URL must be https', ({ assert }) => {
    assert.throws(
      () =>
        new NcmCourierProvider({
          baseUrls: { sandbox: 'http://demo.example.test', production: null },
        }),
      /https/
    )
  })

  test('{grams} g is sent as {weight}')
    .with([
      { grams: 1000, weight: '1' },
      { grams: 250, weight: '0.25' },
      { grams: 2005, weight: '2.005' },
      { grams: 0, weight: undefined },
    ])
    .run(async ({ assert }, row) => {
      const { ncm, sent } = fakeNcm([json(200, { orderid: 1 })])
      await ncm.book(account, bookingRequest({ weightGrams: row.grams }))
      assert.equal((sent[0].body as Record<string, string>).weight, row.weight)
    })
})

test.group('T-FUL-109 NCM adapter: reads', () => {
  test('a parcel detail parses decimal-string money to paisa', async ({ assert }) => {
    const { ncm, sent } = fakeNcm([
      json(200, {
        orderid: 1001,
        cod_charge: '1710.00',
        delivery_charge: '99.00',
        last_delivery_status: 'Delivered',
        payment_status: 'Completed',
        vendor_return: false,
      }),
    ])
    const result = await ncm.getParcel(account, '1001')
    assert.deepEqual(result, {
      ok: true,
      value: {
        externalShipmentId: '1001',
        codAmountMinor: 171000,
        deliveryChargeMinor: 9900,
        lastStatus: 'Delivered',
        paymentStatus: 'Completed',
        returnedToVendor: false,
      },
    })
    assert.equal(sent[0].url, 'https://demo.example.test/api/v1/order?id=1001')
  })

  // NCM's production API sent `vendor_return` as a string ("False") in the one
  // response observed (2026-11-16, VX-16); a truthiness test would read it as
  // a return.
  test('vendor_return {name}')
    .with([
      { name: '"False" (production) is false', value: 'False', want: false },
      { name: '"True" is true', value: 'True', want: true },
      { name: '"true" is true', value: 'true', want: true },
      { name: '" FALSE " is false', value: ' FALSE ', want: false },
      { name: '" True " is true', value: ' True ', want: true },
      { name: 'boolean true is true', value: true, want: true },
      { name: 'boolean false is false', value: false, want: false },
      { name: 'JSON null is unknown', value: null, want: null },
    ] as { name: string; value: unknown; want: boolean | null }[])
    .run(async ({ assert }, row) => {
      const { ncm } = fakeNcm([
        json(200, {
          orderid: 1001,
          cod_charge: '1710.00',
          delivery_charge: '99.00',
          last_delivery_status: 'Delivered',
          payment_status: 'Completed',
          vendor_return: row.value,
        }),
      ])
      const result = await ncm.getParcel(account, '1001')
      assert.isTrue(result.ok)
      if (!result.ok) return
      assert.strictEqual(result.value.returnedToVendor, row.want)
    })

  test('a parcel detail without vendor_return reads it as unknown', async ({ assert }) => {
    const { ncm } = fakeNcm([
      json(200, {
        orderid: 1001,
        cod_charge: '1710.00',
        delivery_charge: '99.00',
        last_delivery_status: 'Delivered',
        payment_status: 'Completed',
      }),
    ])
    const result = await ncm.getParcel(account, '1001')
    assert.isTrue(result.ok)
    if (!result.ok) return
    assert.isNull(result.value.returnedToVendor)
  })

  // Any other value is not guessed: the detail is unreadable, so the delivered
  // check is not applied and ends held for a person (05 §6.3).
  test('vendor_return {name} makes the detail unexpected')
    .with([
      { name: '"None"', value: 'None' },
      { name: '"yes"', value: 'yes' },
      { name: 'an empty string', value: '' },
      { name: '"1"', value: '1' },
      { name: 'the number 1', value: 1 },
      { name: 'the number 0', value: 0 },
      { name: 'an object', value: { value: true } },
    ] as { name: string; value: unknown }[])
    .run(async ({ assert }, row) => {
      const { ncm } = fakeNcm([
        json(200, {
          orderid: 1001,
          cod_charge: '1710.00',
          delivery_charge: '99.00',
          last_delivery_status: 'Delivered',
          payment_status: 'Completed',
          vendor_return: row.value,
        }),
      ])
      const result = await ncm.getParcel(account, '1001')
      assert.isFalse(result.ok)
      if (result.ok) return
      assert.equal(result.error.code, 'unexpected_response')
    })

  test("the status history comes back oldest first, ties in the courier's order", async ({
    assert,
  }) => {
    const { ncm } = fakeNcm([
      json(200, [
        { orderid: 1001, status: 'Delivered', added_time: '2026-01-02T13:24:30.960365+05:45' },
        {
          orderid: 1001,
          status: 'Sent for Delivery',
          added_time: '2026-01-02T13:17:25.326999+05:45',
        },
        {
          orderid: 1001,
          status: 'Pickup Complete',
          added_time: '2026-01-02T13:17:25.326100+05:45',
        },
        {
          orderid: 1001,
          status: 'Pickup Order Created',
          added_time: '2025-12-30T11:32:18.149352+05:45',
        },
      ]),
    ])
    const result = await ncm.getStatusHistory(account, '1001')
    assert.isTrue(result.ok)
    if (!result.ok) return
    assert.deepEqual(
      result.value.map((reading) => reading.rawStatus),
      ['Pickup Order Created', 'Pickup Complete', 'Sent for Delivery', 'Delivered']
    )
    assert.equal(result.value[0].occurredAt?.toISOString(), '2025-12-30T05:47:18.149Z')
  })

  test('a history with a bad time, another parcel or a bad label is refused whole', async ({
    assert,
  }) => {
    for (const bad of [
      { orderid: 1001, status: 'Delivered', added_time: 'yesterday' },
      { orderid: 1002, status: 'Delivered', added_time: '2026-01-02T13:24:30+05:45' },
      { orderid: 1001, status: '', added_time: '2026-01-02T13:24:30+05:45' },
      { orderid: 1001, status: 'x'.repeat(101), added_time: '2026-01-02T13:24:30+05:45' },
    ]) {
      const { ncm } = fakeNcm([
        json(200, [
          bad,
          { orderid: 1001, status: 'Pickup Complete', added_time: '2026-01-01T10:00:00+05:45' },
        ]),
      ])
      const result = await ncm.getStatusHistory(account, '1001')
      assert.isFalse(result.ok)
      if (result.ok) return
      assert.equal(result.error.code, 'unexpected_response')
    }
  })

  test('bulk statuses: only the asked IDs, and unanswered IDs flagged once', async ({ assert }) => {
    const { ncm, sent } = fakeNcm([
      json(200, {
        result: { '1001': 'Arrived', '1002': 'Delivered', '9999': 'Delivered' },
        errors: [1003],
      }),
    ])
    const result = await ncm.getStatuses(account, ['1001', '1002', '1003', '1003', 'not-ncm'])
    assert.deepEqual(sent[0].body, { orders: [1001, 1002, 1003] })
    assert.isTrue(result.ok)
    if (!result.ok) return
    assert.deepEqual(
      [...result.value.statuses],
      [
        ['1001', 'Arrived'],
        ['1002', 'Delivered'],
      ]
    )
    assert.sameMembers(result.value.unanswered, ['not-ncm', '1003'])
  })

  test('bulk statuses with no NCM ID send nothing', async ({ assert }) => {
    const { ncm, sent } = fakeNcm([])
    const result = await ncm.getStatuses(account, ['x', ''])
    assert.deepEqual(result, { ok: true, value: { statuses: new Map(), unanswered: ['x', ''] } })
    const production = await ncm.getStatuses({ ...account, environment: 'production' }, ['x'])
    assert.isFalse(production.ok)
    assert.lengthOf(sent, 0)
  })

  test('{name}')
    .with([
      { name: '404 is not_found', answer: json(404, { detail: 'Not found.' }), code: 'not_found' },
      {
        name: '401 is auth_failed',
        answer: json(401, { detail: 'Invalid token.' }),
        code: 'auth_failed',
      },
      {
        name: 'a body of the wrong shape is unexpected',
        answer: json(200, { orderid: 9 }),
        code: 'unexpected_response',
      },
      { name: 'a timeout is a timeout', answer: timeoutError(), code: 'timeout' },
    ] as { name: string; answer: Answer; code: string }[])
    .run(async ({ assert }, row) => {
      const { ncm } = fakeNcm([row.answer])
      const result = await ncm.getParcel(account, '1001')
      assert.isFalse(result.ok)
      if (result.ok) return
      assert.equal(result.error.code, row.code)
      assertNoSecrets(assert, result)
    })

  test('an ID that is not an NCM order ID is not sent', async ({ assert }) => {
    const { ncm, sent } = fakeNcm([])
    for (const id of ['1001; DROP', '../1', '0', '1e3', '']) {
      const result = await ncm.getStatusHistory(account, id)
      assert.isFalse(result.ok)
    }
    assert.lengthOf(sent, 0)
  })

  test('branches as an array or a paginated list, and assigned branches', async ({ assert }) => {
    const branch = {
      pk: 12,
      name: 'TINKUNE',
      code: 'TINK1',
      district: 'Kathmandu',
      phone: '015199684',
    }
    const expected = {
      name: 'TINKUNE',
      externalBranchId: '12',
      code: 'TINK1',
      courierDistrict: 'Kathmandu',
      coveredAreas: null,
      phone: '015199684',
      latitude: null,
      longitude: null,
    }
    const { ncm } = fakeNcm([
      json(200, [branch, { name: '' }, 'not a branch']),
      json(200, { count: 1, next: null, previous: null, results: [branch] }),
      json(200, ['KATHMANDU', 'POKHARA']),
    ])
    assert.deepEqual(await ncm.listBranches(account), { ok: true, value: [expected] })
    assert.deepEqual(await ncm.listBranches(account), { ok: true, value: [expected] })
    assert.deepEqual(await ncm.listAssignedBranches(account), {
      ok: true,
      value: ['KATHMANDU', 'POKHARA'],
    })
  })

  // The older names stay as fallbacks, and NCM's own names win when a row
  // carries both; a null NCM name falls through to the older one.
  test('branches fall back to the older field names, and NCM names win', async ({ assert }) => {
    const row = (pk: number, name: string, fields: Record<string, unknown>) => ({
      pk,
      name,
      ...fields,
    })
    const read = (pk: number, name: string, district: string | null, areas: string | null) => ({
      name,
      externalBranchId: String(pk),
      code: null,
      courierDistrict: district,
      coveredAreas: areas,
      phone: null,
      latitude: null,
      longitude: null,
    })
    const { ncm } = fakeNcm([
      json(200, [
        row(1, 'OLD NAMES', { district: 'Old District', covered_areas: 'Old Tole' }),
        row(2, 'OLDEST NAME', { areas: 'Oldest Tole' }),
        row(3, 'BOTH NAMES', {
          district_name: 'New District',
          district: 'Old District',
          areas_covered: 'New Tole',
          covered_areas: 'Old Tole',
          areas: 'Oldest Tole',
        }),
        row(4, 'NULL NEW NAMES', {
          district_name: null,
          district: 'Old District',
          areas_covered: null,
          covered_areas: 'Old Tole',
          areas: 'Oldest Tole',
        }),
      ]),
    ])
    assert.deepEqual(await ncm.listBranches(account), {
      ok: true,
      value: [
        read(1, 'OLD NAMES', 'Old District', 'Old Tole'),
        read(2, 'OLDEST NAME', null, 'Oldest Tole'),
        read(3, 'BOTH NAMES', 'New District', 'New Tole'),
        read(4, 'NULL NEW NAMES', 'Old District', 'Old Tole'),
      ],
    })
  })

  // One odd row must not cost the whole list: the sync writes all of it or none.
  test('a branch’s text is cut to what logistics_branches holds, and one without a usable name is left out', async ({
    assert,
  }) => {
    const empty = {
      externalBranchId: null,
      code: null,
      courierDistrict: null,
      coveredAreas: null,
      phone: null,
      latitude: null,
      longitude: null,
    }
    const { ncm } = fakeNcm([
      json(200, [
        { name: 'EMPTY TEXTS', pk: '', code: ' ', district_name: '', areas_covered: '', phone: '' },
        {
          name: 'TOO LONG',
          pk: '9'.repeat(41),
          code: 'C'.repeat(21),
          district_name: 'D'.repeat(81),
          areas_covered: `${'a'.repeat(1999)}𑐎${'b'.repeat(50)}`,
          phone: '0'.repeat(41),
        },
        { name: 'SHORT PHONE', phone: '-' },
        { name: 'NUL', code: 'A\u0000B', areas_covered: 'Tole\u0000' },
        { name: ' PADDED ', code: ' PAD1 ', phone: ' 014000000 ' },
        { name: 'N'.repeat(81) },
        { name: 'X' },
        { name: ' ' },
      ]),
    ])
    assert.deepEqual(await ncm.listBranches(account), {
      ok: true,
      value: [
        { ...empty, name: 'EMPTY TEXTS' },
        { ...empty, name: 'TOO LONG', coveredAreas: `${'a'.repeat(1999)}𑐎` },
        { ...empty, name: 'SHORT PHONE' },
        { ...empty, name: 'NUL' },
        { ...empty, name: 'PADDED', code: 'PAD1', phone: '014000000' },
      ],
    })
  })

  // The row shape NCM's production and demo hosts returned (2026-11-16 and
  // 2026-11-19, VX-16): `district_name` and `areas_covered`, not the names
  // one integration's code reads.
  test('branches read district_name and areas_covered as NCM sends them', async ({ assert }) => {
    const { ncm } = fakeNcm([
      json(200, [
        {
          pk: 101,
          code: 'EXMPL1',
          name: 'EXAMPLE BRANCH',
          geocode: null,
          address: 'Example Road',
          surcharge: '25.00',
          phone: '0100000000',
          phone2: null,
          branch_type: 'Branch',
          areas_covered: 'Example Tole, Example Chowk',
          province_name: 'Example Province',
          district_name: 'Example District',
        },
      ]),
    ])
    assert.deepEqual(await ncm.listBranches(account), {
      ok: true,
      value: [
        {
          name: 'EXAMPLE BRANCH',
          externalBranchId: '101',
          code: 'EXMPL1',
          courierDistrict: 'Example District',
          coveredAreas: 'Example Tole, Example Chowk',
          phone: '0100000000',
          latitude: null,
          longitude: null,
        },
      ],
    })
  })

  test('a branch’s geocode is read as its place, and only inside Nepal', async ({ assert }) => {
    const row = (name: string, geocode: unknown) => ({ name, geocode })
    const { ncm } = fakeNcm([
      json(200, [
        row('SPACED', '28.209929, 83.983370'),
        row('TIGHT', '26.66,87.69'),
        row('OUTSIDE', '0, 0'),
        row('ONE', '27.7'),
        row('WORDS', 'near the temple'),
        row('NONE', null),
      ]),
    ])
    const result = await ncm.listBranches(account)
    assert.deepEqual(
      result.ok && result.value.map((branch) => [branch.name, branch.latitude, branch.longitude]),
      [
        ['SPACED', 28.209929, 83.98337],
        ['TIGHT', 26.66, 87.69],
        ['OUTSIDE', null, null],
        ['ONE', null, null],
        ['WORDS', null, null],
        ['NONE', null, null],
      ]
    )
  })

  // `GET /api/v1/shipping-rate` (api-contract.md; VX-16, so unconfirmed): branch names only, and a
  // `type` NCM does not know answers `200 {"charge":"0"}`, which is never a free delivery (A-61).
  test('T-FUL-109 quoteRate sends the {type} rate type for {service}')
    .with([
      { service: 'Door2Door', type: 'Pickup/Collect', encoded: 'Pickup%2FCollect' },
      { service: 'Branch2Door', type: 'Send', encoded: 'Send' },
      { service: 'Door2Branch', type: 'D2B', encoded: 'D2B' },
      { service: 'Branch2Branch', type: 'B2B', encoded: 'B2B' },
    ])
    .run(async ({ assert }, row) => {
      const { ncm, sent } = fakeNcm([json(200, { charge: '150.00' })])
      const result = await ncm.quoteRate(account, rateRequest({ serviceCode: row.service }))
      assert.deepEqual(result, { ok: true, value: { chargeMinor: 15000 } })
      assert.lengthOf(sent, 1)
      assert.equal(sent[0].method, 'GET')
      assert.equal(
        sent[0].url,
        `https://demo.example.test/api/v1/shipping-rate?creation=TINKUNE&destination=POKHARA&type=${row.encoded}`
      )
      // The token goes in the header as the other reads send it, and a GET has no body.
      assert.equal(sent[0].headers.Authorization, `Token ${TOKEN}`)
      assert.equal(sent[0].headers.Accept, 'application/json')
      assert.isUndefined(sent[0].body)
      assert.equal(sent[0].redirect, 'error')
    })

  test('T-FUL-109 quoteRate encodes the branch names in the query string', async ({ assert }) => {
    const { ncm, sent } = fakeNcm([json(200, { charge: '99.00' })])
    await ncm.quoteRate(
      account,
      rateRequest({ originBranchName: 'NEW BANESHWOR', destinationBranchName: 'A&B/C=D?' })
    )
    assert.equal(
      sent[0].url,
      'https://demo.example.test/api/v1/shipping-rate?creation=NEW%20BANESHWOR&destination=A%26B%2FC%3DD%3F&type=Pickup%2FCollect'
    )
    assert.notInclude(sent[0].url, TOKEN)
  })

  test('T-FUL-109 quoteRate makes no call for an unknown service or a blank branch', async ({
    assert,
  }) => {
    const { ncm, sent } = fakeNcm([])
    const unknown = await ncm.quoteRate(account, rateRequest({ serviceCode: 'Branch2Office' }))
    assert.deepEqual(unknown, {
      ok: false,
      error: { code: 'invalid_request', httpStatus: null, fields: [], retryable: false },
    })
    const noOrigin = await ncm.quoteRate(account, rateRequest({ originBranchName: '  ' }))
    assert.deepEqual(noOrigin, {
      ok: false,
      error: { code: 'invalid_branch', httpStatus: null, fields: ['creation'], retryable: false },
    })
    const noDestination = await ncm.quoteRate(account, rateRequest({ destinationBranchName: '' }))
    assert.deepEqual(noDestination, {
      ok: false,
      error: {
        code: 'invalid_branch',
        httpStatus: null,
        fields: ['destination'],
        retryable: false,
      },
    })
    // Not NCM's own type names: those are the rate vocabulary, not the booking one.
    for (const serviceCode of ['Pickup/Collect', 'Send', 'D2B', 'B2B', '']) {
      const result = await ncm.quoteRate(account, rateRequest({ serviceCode }))
      assert.isFalse(result.ok)
    }
    assert.lengthOf(sent, 0)
  })

  test('T-FUL-109 quoteRate reads the charge {name} as {paisa} paisa')
    .with([
      { name: '"150.00"', charge: '150.00', paisa: 15000 },
      { name: '"99"', charge: '99', paisa: 9900 },
      { name: '"150.5"', charge: '150.5', paisa: 15050 },
      { name: '"0.01"', charge: '0.01', paisa: 1 },
      { name: '"1,299.50"', charge: '1,299.50', paisa: 129950 },
      // Money fields are decimal strings, but the label's cod_charge came back as a number (VX-16).
      { name: 'as the JSON number 150.5', charge: 150.5, paisa: 15050 },
    ] as { name: string; charge: unknown; paisa: number }[])
    .run(async ({ assert }, row) => {
      const { ncm } = fakeNcm([json(200, { charge: row.charge })])
      const result = await ncm.quoteRate(account, rateRequest())
      assert.deepEqual(result, { ok: true, value: { chargeMinor: row.paisa } })
    })

  // None of these may become a delivery fee: the caller falls back to the zone rate (A-61).
  test('T-FUL-109 quoteRate gives an error for {name}')
    .with([
      {
        name: 'a charge of "0" (an unknown type)',
        answer: json(200, { charge: '0' }),
        code: 'unexpected_response',
      },
      {
        name: 'a charge of "0.00"',
        answer: json(200, { charge: '0.00' }),
        code: 'unexpected_response',
      },
      {
        name: 'a charge of the number 0',
        answer: json(200, { charge: 0 }),
        code: 'unexpected_response',
      },
      { name: 'a missing charge', answer: json(200, {}), code: 'unexpected_response' },
      {
        name: 'a null charge',
        answer: json(200, { charge: null }),
        code: 'unexpected_response',
      },
      {
        name: 'a non-numeric charge',
        answer: json(200, { charge: 'free' }),
        code: 'unexpected_response',
      },
      {
        name: 'an empty charge',
        answer: json(200, { charge: '' }),
        code: 'unexpected_response',
      },
      {
        name: 'a negative charge',
        answer: json(200, { charge: '-50.00' }),
        code: 'unexpected_response',
      },
      {
        name: 'a charge with three decimals',
        answer: json(200, { charge: '99.999' }),
        code: 'unexpected_response',
      },
      {
        name: 'a charge that is an object',
        answer: json(200, { charge: { amount: '150.00' } }),
        code: 'unexpected_response',
      },
      {
        name: 'a body that is a list',
        answer: json(200, ['150.00']),
        code: 'unexpected_response',
      },
      {
        name: 'a 200 HTML page (a branch name NCM does not know)',
        answer: { status: 200, body: '<html>Branch not found</html>' },
        code: 'unexpected_response',
      },
      {
        name: 'an HTML 502 from a proxy',
        answer: { status: 502, body: '<html>Bad Gateway</html>' },
        code: 'courier_error',
      },
      {
        name: 'a 500',
        answer: json(500, { detail: 'Server Error' }),
        code: 'courier_error',
      },
      {
        name: 'a 401 that repeats the token',
        answer: json(401, { detail: `Invalid token ${TOKEN}` }),
        code: 'auth_failed',
      },
      { name: 'a 403', answer: json(403, { detail: 'Forbidden' }), code: 'auth_failed' },
      { name: 'a 404', answer: json(404, { detail: 'Not found.' }), code: 'not_found' },
      {
        name: 'a 429',
        answer: json(429, { detail: 'Request was throttled.' }),
        code: 'rate_limited',
      },
      {
        name: 'a 400',
        answer: json(400, { message: 'Invalid branch' }),
        code: 'invalid_request',
      },
      { name: 'a timeout', answer: timeoutError(), code: 'timeout' },
      {
        name: 'a refused connection',
        answer: causeError('ECONNREFUSED'),
        code: 'connection_failed',
      },
      {
        name: 'a connection lost after sending',
        answer: causeError('UND_ERR_SOCKET'),
        code: 'courier_error',
      },
      { name: 'a body that breaks while read', answer: 'break_body', code: 'courier_error' },
    ] as { name: string; answer: Answer; code: string }[])
    .run(async ({ assert }, row) => {
      const { ncm, sent } = fakeNcm([row.answer])
      const result = await ncm.quoteRate(account, rateRequest())
      assert.isFalse(result.ok)
      if (result.ok) return
      assert.equal(result.error.code, row.code)
      // A quote is never retried by the adapter; the caller decides (A-61).
      assert.lengthOf(sent, 1)
      assertNoSecrets(assert, result)
    })

  test('T-FUL-109 quoteRate ends a call that never answers with a timeout', async ({ assert }) => {
    // The adapter's own timeout ends it; a timeout shorter than the rate's 3 seconds wins.
    const { ncm } = fakeNcm(['hang'], 50)
    const result = await ncm.quoteRate(account, rateRequest())
    assert.isFalse(result.ok)
    if (result.ok) return
    assert.equal(result.error.code, 'timeout')
  })

  test('T-FUL-109 quoteRate waits at most 3 seconds in total; the other reads keep the adapter timeout', async ({
    assert,
  }) => {
    const original = AbortSignal.timeout
    const waits: number[] = []
    AbortSignal.timeout = (milliseconds: number) => {
      waits.push(milliseconds)
      return original.call(AbortSignal, milliseconds)
    }
    try {
      const { ncm } = fakeNcm([json(200, { charge: '150.00' }), json(200, ['TINKUNE'])])
      await ncm.quoteRate(account, rateRequest())
      await ncm.listAssignedBranches(account)
    } finally {
      AbortSignal.timeout = original
    }
    assert.equal(NCM_RATE_TIMEOUT_MS, 3000)
    assert.deepEqual(waits, [3000, 10_000])
  })

  test('T-FUL-109 quoteRate sends nothing when the credentials cannot be used, or for production', async ({
    assert,
  }) => {
    const { ncm, sent } = fakeNcm([])
    const broken: CourierAccount = {
      ...account,
      credentials: async () => {
        throw new Error('decrypt failed')
      },
    }
    const noCredentials = await ncm.quoteRate(broken, rateRequest())
    assert.isFalse(noCredentials.ok)
    if (!noCredentials.ok) assert.equal(noCredentials.error.code, 'credentials_unavailable')
    const production = await ncm.quoteRate({ ...account, environment: 'production' }, rateRequest())
    assert.isFalse(production.ok)
    if (!production.ok) assert.equal(production.error.code, 'not_configured')
    assert.lengthOf(sent, 0)
  })
})

test.group('T-FUL-109 NCM adapter: callbacks and errors', () => {
  const ncm = new NcmCourierProvider({ baseUrls: { sandbox: null, production: null } })

  test('a bulk callback becomes one event per parcel, with a redacted payload', ({ assert }) => {
    const parsed = ncm.parseCallback(
      JSON.stringify({
        event: 'pickup_completed',
        order_ids: [1001, '1002', 'TEST-1', 1001],
        status: 'Pickup Complete',
        timestamp: '2026-01-02T13:17:25+05:45',
        vendor_name: RECIPIENT.name,
        phone: RECIPIENT.phone,
      })
    )
    assert.equal(parsed.kind, 'events')
    if (parsed.kind !== 'events') return
    assert.deepEqual(
      parsed.events.map((event) => event.externalShipmentId),
      ['1001', '1002']
    )
    assert.deepEqual(parsed.events[0].payload, {
      event: 'pickup_completed',
      status: 'Pickup Complete',
      timestamp: '2026-01-02T13:17:25+05:45',
    })
    assertNoSecrets(assert, parsed)
  })

  test('text PostgreSQL cannot store is dropped like a label that is too long', ({ assert }) => {
    for (const bad of ['Pickup\u0000', 'Pickup \ud83d']) {
      const parsed = ncm.parseCallback(
        JSON.stringify({
          event: 'pickup_completed',
          order_id: 1001,
          status: bad,
          timestamp: `2026-01-02T13:17:25+05:45${bad}`,
        })
      )
      assert.equal(parsed.kind, 'events')
      if (parsed.kind !== 'events') return
      assert.equal(parsed.events[0].rawStatus, 'pickup_completed')
      assert.isNull(parsed.events[0].occurredAt)
      assert.deepEqual(parsed.events[0].payload, { event: 'pickup_completed' })
      assert.deepEqual(ncm.parseCallback(JSON.stringify({ event: bad, order_id: 1001 })), {
        kind: 'invalid',
      })
    }
  })

  test('a single-parcel callback, one without a label, and an undocumented event', ({ assert }) => {
    const single = ncm.parseCallback(
      JSON.stringify({ event: 'delivery_completed', order_id: 1001 })
    )
    assert.equal(single.kind, 'events')
    if (single.kind !== 'events') return
    assert.equal(single.events[0].externalShipmentId, '1001')
    // No label: the event stands in for it (04a §9.14 `raw_status`).
    assert.equal(single.events[0].rawStatus, 'delivery_completed')
    assert.isNull(single.events[0].occurredAt)

    const longLabel = ncm.parseCallback(
      JSON.stringify({ event: 'sent_for_delivery', order_id: 1001, status: 'x'.repeat(101) })
    )
    assert.equal(longLabel.kind, 'events')
    if (longLabel.kind !== 'events') return
    // A label over the inbox's 100 characters is dropped; the event stands in.
    assert.equal(longLabel.events[0].rawStatus, 'sent_for_delivery')

    const undocumented = ncm.parseCallback(
      JSON.stringify({ event: 'returned_to_warehouse', order_id: '1001', status: 'x' })
    )
    assert.equal(undocumented.kind, 'events')
  })

  test('T-FUL-118 test events, comments and malformed bodies', ({ assert }) => {
    const testEvent = {
      event: 'order.status.changed',
      order_id: 'TEST-123456',
      status: 'In Transit',
      timestamp: '2024-01-01T12:00:00+05:45',
      test: true,
    }
    assert.deepEqual(ncm.parseCallback(JSON.stringify(testEvent)), { kind: 'test' })
    assert.deepEqual(
      ncm.parseCallback(JSON.stringify({ event: 'comment_added', order_id: '1001', comment: 'x' })),
      { kind: 'comment', externalShipmentId: '1001' }
    )
    for (const body of [
      'not json',
      '[]',
      '{}',
      '{"event":"pickup_completed"}',
      '{"event":"pickup_completed","order_id":"TEST-1"}',
      '{"event":"comment_added"}',
      '{"event":"comment_added","order_id":"TEST-1"}',
      JSON.stringify({ event: 'x'.repeat(101), order_id: 1001 }),
    ]) {
      assert.deepEqual(ncm.parseCallback(body), { kind: 'invalid' })
    }
  })

  test('only known create fields survive from the four error shapes', ({ assert }) => {
    assert.deepEqual(ncmErrorFields({ detail: 'Not found.' }), [])
    assert.deepEqual(ncmErrorFields({ message: 'Order not found' }), [])
    assert.deepEqual(ncmErrorFields({ success: false, message: 'Please enter a valid URL' }), [])
    assert.deepEqual(ncmErrorFields({ Error: { cod_charge: 'Invalid COD Amount' } }), [
      'cod_charge',
    ])
    assert.deepEqual(ncmErrorFields('<html>'), [])
    assert.deepEqual(ncmErrorFields({ Error: { [RECIPIENT.phone]: 'x', toString: 'y' } }), [
      'other',
    ])
  })

  test('callback events go into keys only when NCM documents them', ({ assert }) => {
    assert.equal(ncmCallbackKeyEvent('pickup_completed'), 'pickup_completed')
    assert.equal(ncmCallbackKeyEvent('pickup_completed_x'), 'unknown')
    assert.equal(ncmCallbackKeyEvent('constructor'), 'unknown')
  })

  test('NCM declares no cancellation, no reference lookup and no signed callback', ({ assert }) => {
    assert.isFalse(NCM_CAPABILITIES.cancellation)
    assert.isFalse(NCM_CAPABILITIES.reference_lookup)
    assert.isFalse(NCM_CAPABILITIES.signed_callback)
    assert.isTrue(NCM_CAPABILITIES.branches)
  })

  test('T-FUL-109 NCM declares the rates capability, which the delivery fee asks for', ({
    assert,
  }) => {
    assert.isTrue(NCM_CAPABILITIES.rates)
    assert.isTrue(ncm.capabilities.rates)
  })
})

test.group('T-FUL-118 NCM adapter: the comments on a parcel', () => {
  const row = (pk: unknown, comments: unknown, values: Record<string, unknown> = {}) => ({
    pk,
    orderid: 1001,
    comments,
    addedBy: 'NCM Staff',
    added_time: '2026-12-13T10:00:00.000000+05:45',
    ...values,
  })

  test('T-FUL-118 the list is oldest first, and says who wrote each, never by name', async ({
    assert,
  }) => {
    const { ncm, sent } = fakeNcm([
      json(200, [
        row(12, ' Not reachable ', { added_time: '2026-12-13T11:00:00.000000+05:45' }),
        row('11', 'Please call', { addedBy: 'Vendor' }),
      ]),
    ])
    assert.deepEqual(await ncm.listComments(account, '1001'), {
      ok: true,
      value: [
        {
          externalId: '11',
          byShop: true,
          body: 'Please call',
          writtenAt: new Date('2026-12-13T04:15:00.000Z'),
        },
        {
          externalId: '12',
          byShop: false,
          body: 'Not reachable',
          writtenAt: new Date('2026-12-13T05:15:00.000Z'),
        },
      ],
    })
    assert.equal(sent[0].url, 'https://demo.example.test/api/v1/order/comment?id=1001')
  })

  test('T-FUL-118 an odd row is left out, a long one is cut, and the others are kept', async ({
    assert,
  }) => {
    const { ncm } = fakeNcm([
      json(200, [
        row(1, 'Fine'),
        row(2, '   '),
        row(3, null),
        row(4, 'No time', { added_time: 'soon' }),
        row(5, 'Another parcel', { orderid: 1002 }),
        row(null, 'No ID'),
        row('x7', 'Odd ID'),
        row(8, `Bad${String.fromCharCode(0)}byte`),
        'text',
        row(9, 'न'.repeat(2500)),
      ]),
    ])
    const answer = await ncm.listComments(account, '1001')
    assert.isTrue(answer.ok)
    const comments = answer.ok ? answer.value : []
    assert.deepEqual(
      comments.map((comment) => comment.externalId),
      ['1', '9']
    )
    assert.lengthOf([...comments[1].body], 2000)
  })

  test('T-FUL-118 no comments is an empty list, and anything else is not one', async ({
    assert,
  }) => {
    for (const body of [[], { detail: 'No comments found' }]) {
      const { ncm } = fakeNcm([json(200, body)])
      assert.deepEqual(await ncm.listComments(account, '1001'), { ok: true, value: [] })
    }
    for (const answer of [json(200, { detail: 'odd' }), json(500, {}), timeoutError()]) {
      const { ncm } = fakeNcm([answer])
      const read = await ncm.listComments(account, '1001')
      assert.isFalse(read.ok)
    }
    const { ncm, sent } = fakeNcm([])
    const odd = await ncm.listComments(account, '1001&x=1')
    assert.isFalse(odd.ok)
    assert.lengthOf(sent, 0)
  })

  test('T-FUL-118 the newest comments of the account say which parcel has news, and no words', async ({
    assert,
  }) => {
    const { ncm, sent } = fakeNcm([
      json(200, [row(21, 'Words'), row(22, 'Words', { orderid: 1002 }), row(null, 'Words')]),
    ])
    assert.deepEqual(await ncm.listNewestComments(account), {
      ok: true,
      value: [
        { externalId: '21', externalShipmentId: '1001' },
        { externalId: '22', externalShipmentId: '1002' },
      ],
    })
    assert.equal(sent[0].url, 'https://demo.example.test/api/v1/order/getbulkcomments')
  })

  test('T-FUL-118 a comment is posted once, and what is not a clear yes or no is unknown', async ({
    assert,
  }) => {
    const words = forCourier({ audience: 'courier', body: 'Please call' })
    const { ncm, sent } = fakeNcm([json(200, { message: 'Comment successfully created' })])
    assert.deepEqual(await ncm.postComment(account, '1001', words), { outcome: 'succeeded' })
    assert.deepEqual(
      sent.map((one) => [one.method, one.url, one.body]),
      [
        [
          'POST',
          'https://demo.example.test/api/v1/comment',
          { orderid: '1001', comments: 'Please call' },
        ],
      ]
    )
    for (const [answer, outcome] of [
      [json(400, { comments: ['too long'] }), 'refused'],
      [json(401, { detail: 'Invalid token.' }), 'refused'],
      [json(502, {}), 'unknown'],
      [timeoutError(), 'unknown'],
    ] as const) {
      const one = fakeNcm([answer])
      const result = await one.ncm.postComment(account, '1001', words)
      assert.equal(result.outcome, outcome)
      assert.lengthOf(one.sent, 1)
    }
  })

  test('T-FUL-118 the word NCM cancels on is never posted as a comment, whoever asks', async ({
    assert,
  }) => {
    const { ncm, sent } = fakeNcm([])
    const words = forCourier({ audience: 'courier', body: ' Cancel. ' })
    const result = await ncm.postComment(account, '1001', words)
    assert.equal(result.outcome, 'refused')
    assert.deepEqual(sent, [])
  })

  test('T-FUL-118 only "cancel" alone is the word NCM cancels on', ({ assert }) => {
    for (const body of ['cancel', 'Cancel', ' CANCEL. ', '"cancel"!']) {
      assert.isTrue(isNcmCancelComment(body), body)
    }
    for (const body of ['cancel it', 'Do not cancel', 'cancelled', '']) {
      assert.isFalse(isNcmCancelComment(body), body)
    }
  })
})

test.group('T-FUL-114 NCM adapter: asking for a cancellation by comment', () => {
  const since = new Date('2026-12-13T10:00:00.000+05:45')
  const comment = (comments: string, addedBy: string, time: string) => ({
    pk: 1,
    orderid: 1001,
    comments,
    addedBy,
    added_time: `2026-12-13T${time}.000000+05:45`,
  })

  test('the thread is read first, then "cancel" is posted on the parcel', async ({ assert }) => {
    const { ncm, sent } = fakeNcm([
      json(200, []),
      json(200, { message: 'Comment successfully created' }),
    ])
    const outcome = await ncm.requestCancellation(account, '1001', since)

    assert.deepEqual(outcome, { outcome: 'succeeded' })
    assert.deepEqual(
      sent.map((one) => [one.method, one.url]),
      [
        ['GET', 'https://demo.example.test/api/v1/order/comment?id=1001'],
        ['POST', 'https://demo.example.test/api/v1/comment'],
      ]
    )
    assert.deepEqual(sent[1].body, { orderid: '1001', comments: 'cancel' })
    assert.equal(sent[1].headers.Authorization, `Token ${TOKEN}`)
  })

  test('a parcel with no comments answers a detail, not a list, and "cancel" is posted', async ({
    assert,
  }) => {
    // As NCM's demo host answered on 2026-12-13.
    const { ncm, sent } = fakeNcm([
      json(200, { detail: 'No comments found' }),
      json(200, { message: 'Comment successfully created' }),
    ])
    assert.deepEqual(await ncm.requestCancellation(account, '1001', since), {
      outcome: 'succeeded',
    })
    assert.equal(sent[1]?.method, 'POST')
  })

  test('a "cancel" of ours already on the thread since the request is not posted again', async ({
    assert,
  }) => {
    const { ncm, sent } = fakeNcm([json(200, [comment(' Cancel ', 'Vendor', '10:00:30')])])
    assert.deepEqual(await ncm.requestCancellation(account, '1001', since), {
      outcome: 'succeeded',
    })
    assert.lengthOf(sent, 1)
  })

  test('an older "cancel", another comment or one by NCM does not count', async ({ assert }) => {
    const { ncm, sent } = fakeNcm([
      json(200, [
        comment('cancel', 'Vendor', '08:00:00'),
        comment('cancel', 'NCM Staff', '10:00:30'),
        comment('please call first', 'Vendor', '10:00:30'),
      ]),
      json(200, { message: 'Comment successfully created' }),
    ])
    await ncm.requestCancellation(account, '1001', since)
    assert.equal(sent[1]?.method, 'POST')
  })

  test('nothing is posted when the thread cannot be read', async ({ assert }) => {
    for (const answer of [json(500, {}), json(200, { detail: 'odd' }), timeoutError()]) {
      const { ncm, sent } = fakeNcm([answer])
      const outcome = await ncm.requestCancellation(account, '1001', since)
      assert.equal(outcome.outcome, 'refused')
      assert.lengthOf(sent, 1)
    }
  })

  test('a post that NCM refuses is refused; one that may have been stored is unknown', async ({
    assert,
  }) => {
    const answers = [
      [json(401, { detail: 'Invalid token.' }), 'refused', 'auth_failed'],
      [json(400, { Error: { 'Order Id': 'nope' } }), 'refused', 'invalid_request'],
      [json(500, {}), 'unknown', 'courier_error'],
      [timeoutError(), 'unknown', 'timeout'],
    ] as const
    for (const [answer, expected, code] of answers) {
      const { ncm } = fakeNcm([json(200, []), answer])
      const outcome = await ncm.requestCancellation(account, '1001', since)
      assert.equal(outcome.outcome, expected)
      assert.equal(outcome.outcome === 'succeeded' ? null : outcome.error.code, code)
      assertNoSecrets(assert, outcome)
    }
  })

  test('an id that is not NCM’s is never sent', async ({ assert }) => {
    const { ncm, sent } = fakeNcm([])
    const outcome = await ncm.requestCancellation(account, '1001&x=1', since)
    assert.equal(outcome.outcome, 'refused')
    assert.lengthOf(sent, 0)
  })
})
