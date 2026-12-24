import { test } from '@japa/runner'
import { request as httpRequest } from 'node:http'
import router from '@adonisjs/core/services/router'
import db from '@adonisjs/lucid/services/db'
import env from '#start/env'
import {
  bodyLimitFor,
  DEFAULT_BODY_LIMIT_BYTES,
  RAW_BODY_OPERATIONS,
} from '#middleware/request_body_middleware'

/*
 * Request body shape and size (docs/06 §9.2, ADR-0013):
 * - T-MED-002: a `multipart/form-data` body is refused on every route of the
 *   router, whatever the method, with 422 `VALIDATION_FAILED`
 *   (`unsupported_media_type`) on the API and a 422 page elsewhere, before
 *   the session or CSRF check, so it writes no session row.
 * - T-API-013: a JSON body over the route's limit (256 KB, 512 KB for the
 *   catalog writes) is 413 `PAYLOAD_TOO_LARGE`, also before the session.
 * - T-SEC-003: a JSON body that is not an object (an array, a string, a number,
 *   `true`, `false`, `null`) is refused on every `/api/v1` operation with an unsafe
 *   method, one that takes no body included, 422 `VALIDATION_FAILED`
 *   (`malformed_json`) until 06 adopts the proposed 400 code, before the session.
 *   The two webhook receivers are exempt from the array check only (06 §3.5,
 *   notes 88 and 99). A NUL or half of a surrogate pair anywhere in the body's
 *   text is refused on the same operations, 422 `VALIDATION_FAILED`
 *   (`invalid_character`) naming each field (06 §3.5): PostgreSQL stores no NUL,
 *   and neither of them in `jsonb`, so it was a 500.
 *
 * The routes below exist only in this test run.
 */

router.post('/api/v1/__test__/body-echo', ({ request }) => ({ size: request.raw()?.length ?? 0 }))

const host = () => env.get('HOST')
const port = () => Number(env.get('PORT'))

type Answer = {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: string
}

// node:http, because fetch refuses a body on GET and HEAD.
function send(
  method: string,
  path: string,
  headers: Record<string, string>,
  body: string | Buffer
) {
  return new Promise<Answer>((resolve, reject) => {
    const req = httpRequest(
      {
        host: host(),
        port: port(),
        method,
        path,
        headers: { ...headers, 'Content-Length': Buffer.byteLength(body) },
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString(),
          })
        )
      }
    )
    req.on('error', reject)
    req.end(body)
  })
}

/*
 * Declares a body of `length` bytes but sends only `head`, then waits for
 * the answer. An answer that arrives proves the server refused the body
 * without reading it: reading would wait for bytes that never come.
 */
function answerBeforeBody(
  method: string,
  path: string,
  headers: Record<string, string>,
  length: number,
  head: Buffer
) {
  return new Promise<Answer>((resolve, reject) => {
    const req = httpRequest(
      {
        host: host(),
        port: port(),
        method,
        path,
        headers: { ...headers, 'Content-Length': length },
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => {
          clearTimeout(timer)
          req.destroy()
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString(),
          })
        })
      }
    )
    const timer = setTimeout(() => {
      req.destroy()
      reject(new Error(`${method} ${path} waited for the body: it was being read`))
    }, 3000)
    req.on('error', (error) => {
      if (!req.destroyed) reject(error)
    })
    req.write(head)
  })
}

const BOUNDARY = 'dripnepal-test-boundary'
const MULTIPART = [
  `--${BOUNDARY}`,
  'Content-Disposition: form-data; name="file"; filename="photo.jpg"',
  'Content-Type: image/jpeg',
  '',
  'not really a jpeg',
  `--${BOUNDARY}--`,
  '',
].join('\r\n')

// A value each parameter's matcher accepts: a UUID, a public ID (04a §7.6) for `:publicId`, an
// order number (04a §11.1) for `:orderNumber`, a shop order number for `:shopOrderNumber` and a
// size of a chat photo's picture for `:size` (chat part C5).
const PARAMETER_VALUES: Record<string, string> = {
  publicId: 'ZZZZZZZZ',
  size: 'thumb',
  file: 'urls-1.xml',
  orderNumber: 'DN-ZZZZZZZ',
  shopOrderNumber: 'DN-ZZZZZZZ-1',
}

// Every route the router knows, with each parameter filled in.
function everyRoute() {
  const routes: { method: string; path: string }[] = []
  for (const list of Object.values(router.toJSON())) {
    for (const route of list) {
      const path = route.pattern
        .replace(
          /:([^/]+)/g,
          (_match: string, name: string) =>
            PARAMETER_VALUES[name] ?? '0195f3a0-0000-7000-8000-000000000001'
        )
        .replace(/\*/g, 'any')
      for (const method of route.methods) routes.push({ method, path })
    }
  }
  return routes
}

const sessionCount = async () => {
  const [{ count }] = await db.from('sessions').count('* as count')
  return Number(count)
}

test.group('T-MED-002 multipart is refused on every route', () => {
  test('T-MED-002 every route answers 422 to a multipart body and writes no session', async ({
    assert,
  }) => {
    const routes = everyRoute()
    // The application's routes and those the spec files of this run register.
    assert.deepInclude(routes, { method: 'GET', path: '/dev/design-system' })
    assert.deepInclude(routes, { method: 'POST', path: '/api/v1/__test__/body-echo' })
    const before = await sessionCount()

    for (const { method, path } of routes) {
      const answer = await send(
        method,
        path,
        {
          'Content-Type': `multipart/form-data; boundary=${BOUNDARY}`,
          'Accept': 'application/json',
        },
        MULTIPART
      )
      assert.equal(answer.status, 422, `${method} ${path}`)
      assert.isUndefined(
        ([] as string[])
          .concat(answer.headers['set-cookie'] ?? [])
          .find((c) => c.startsWith('dripnepal_session=')),
        `${method} ${path} set a session cookie`
      )
      if (path.startsWith('/api/') && method !== 'HEAD') {
        const problem = JSON.parse(answer.body)
        assert.equal(problem.code, 'VALIDATION_FAILED', `${method} ${path}`)
        assert.equal(problem.errors[0].code, 'unsupported_media_type', `${method} ${path}`)
      }
    }
    assert.equal(await sessionCount(), before)
  })

  test('T-MED-002 a large upload is answered before its body is sent', async ({ assert }) => {
    const head = Buffer.from(MULTIPART.slice(0, -`--${BOUNDARY}--\r\n`.length))
    const answer = await answerBeforeBody(
      'POST',
      '/api/v1/__test__/body-echo',
      { 'Content-Type': `multipart/form-data; boundary=${BOUNDARY}` },
      3 * 1024 * 1024,
      head
    )
    assert.equal(answer.status, 422)
    assert.equal(JSON.parse(answer.body).errors[0].code, 'unsupported_media_type')
  })
})

test.group('T-API-013 JSON body limits', () => {
  const json = (bytes: number) => JSON.stringify({ text: 'x'.repeat(bytes - 11) })

  test('T-API-013 {label} answers {status}')
    .with([
      // Passes the size check; then fails CSRF (no token), which runs after it.
      {
        label: 'a body just under 256 KB',
        bytes: DEFAULT_BODY_LIMIT_BYTES,
        status: 403,
        code: 'FORBIDDEN',
      },
      {
        label: 'a body just over 256 KB',
        bytes: DEFAULT_BODY_LIMIT_BYTES + 1,
        status: 413,
        code: 'PAYLOAD_TOO_LARGE',
      },
      // The body parser's own json.limit (512 KB).
      { label: 'a body over 512 KB', bytes: 600 * 1024, status: 413, code: 'PAYLOAD_TOO_LARGE' },
    ])
    .run(async ({ assert }, { bytes, status, code }) => {
      const body = json(bytes)
      assert.lengthOf(body, bytes)
      const before = await sessionCount()
      const answer = await send(
        'POST',
        '/api/v1/__test__/body-echo',
        { 'Content-Type': 'application/json' },
        body
      )
      assert.equal(answer.status, status)
      assert.equal(JSON.parse(answer.body).code, code)
      if (status === 413) assert.equal(await sessionCount(), before)
    })

  test('T-API-013 the catalog writes may send 512 KB', ({ assert }) => {
    for (const operation of ['createProduct', 'updateProduct', 'replaceProductVariants']) {
      assert.equal(bodyLimitFor(operation), 512 * 1024)
    }
    assert.equal(bodyLimitFor('placeOrder'), 256 * 1024)
    assert.equal(bodyLimitFor(undefined), 256 * 1024)
  })

  test('T-API-013 a 900 KB {type} body is refused from its length, before it is read')
    .with([
      { type: 'form', contentType: 'application/x-www-form-urlencoded', head: 'text=' },
      { type: 'text', contentType: 'text/plain', head: 'x' },
      { type: 'JSON', contentType: 'application/json', head: '{"text":"' },
    ])
    .run(async ({ assert }, { contentType, head }) => {
      const before = await sessionCount()
      const answer = await answerBeforeBody(
        'POST',
        '/api/v1/__test__/body-echo',
        { 'Content-Type': contentType },
        900 * 1024,
        Buffer.from(head)
      )
      assert.equal(answer.status, 413)
      assert.equal(JSON.parse(answer.body).code, 'PAYLOAD_TOO_LARGE')
      assert.equal(await sessionCount(), before)
    })
})

// The operations of the router a JSON body can reach: `/api/v1`, an unsafe method (the body
// parser reads only those), whether or not the operation takes a body.
function bodyOperations() {
  const routes: { method: string; path: string; name: string | undefined }[] = []
  for (const list of Object.values(router.toJSON())) {
    for (const route of list) {
      if (!route.pattern.startsWith('/api/v1/')) continue
      const path = route.pattern.replace(
        /:([^/]+)/g,
        (_match: string, name: string) =>
          PARAMETER_VALUES[name] ?? '0195f3a0-0000-7000-8000-000000000001'
      )
      for (const method of route.methods) {
        if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
          routes.push({ method, path, name: route.name })
        }
      }
    }
  }
  return routes
}

test.group('T-SEC-003 a JSON body is an object on every /api/v1 operation', () => {
  const NOT_AN_OBJECT = ['[]', '[{"shop_id":"x"}]', '"text"', '1', 'null', 'false']

  test('T-SEC-003 every operation answers 422 malformed_json to a non-object body and writes no session', async ({
    assert,
  }) => {
    const operations = bodyOperations().filter(
      (operation) => !RAW_BODY_OPERATIONS.has(operation.name ?? '')
    )
    // The application's operations, one that takes no body among them, and this run's test route.
    assert.isAbove(operations.length, 40)
    assert.deepInclude(
      operations.map(({ method, path }) => ({ method, path })),
      { method: 'POST', path: '/api/v1/__test__/body-echo' }
    )
    assert.isTrue(operations.some((operation) => operation.name === 'publishProduct'))
    const before = await sessionCount()

    for (const { method, path } of operations) {
      for (const body of NOT_AN_OBJECT) {
        const answer = await send(
          method,
          path,
          { 'Content-Type': 'application/json', 'Accept': 'application/json' },
          body
        )
        assert.equal(answer.status, 422, `${method} ${path} ${body}`)
        const problem = JSON.parse(answer.body)
        assert.equal(problem.code, 'VALIDATION_FAILED', `${method} ${path} ${body}`)
        assert.deepEqual(
          problem.errors.map((item: { field: unknown; code: string }) => [item.field, item.code]),
          [[null, 'malformed_json']],
          `${method} ${path} ${body}`
        )
        assert.isUndefined(
          ([] as string[])
            .concat(answer.headers['set-cookie'] ?? [])
            .find((c) => c.startsWith('dripnepal_session=')),
          `${method} ${path} ${body} set a session cookie`
        )
      }
    }
    assert.equal(await sessionCount(), before)
  })

  test('T-SEC-003 an object, an empty object and no body at all pass the check', async ({
    assert,
  }) => {
    for (const body of ['{}', '{"text":"x"}', '']) {
      const answer = await send(
        'POST',
        '/api/v1/__test__/body-echo',
        { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        body
      )
      // Past the body checks, the CSRF check (no token here) is what refuses it.
      assert.equal(answer.status, 403, `body ${JSON.stringify(body)}`)
      assert.equal(JSON.parse(answer.body).code, 'FORBIDDEN', `body ${JSON.stringify(body)}`)
    }
  })

  test('T-SEC-003 the two webhook receivers are exempt: their raw payload is theirs to check', ({
    assert,
  }) => {
    assert.sameMembers(
      [...RAW_BODY_OPERATIONS],
      ['receivePaymentWebhook', 'receiveCourierCallback']
    )
    const names = bodyOperations().map((operation) => operation.name)
    assert.include(names, 'receiveCourierCallback')
  })

  test('T-SEC-003 the courier callback receiver gets an array body, which is its own to refuse', async ({
    assert,
  }) => {
    const callback = bodyOperations().find(
      (operation) => operation.name === 'receiveCourierCallback'
    )!
    const answer = await send(
      callback.method,
      callback.path,
      { 'Content-Type': 'application/json', 'Accept': 'application/json' },
      '[]'
    )
    assert.isFalse(answer.body.includes('malformed_json'), answer.body)
  })
})

test.group('T-SEC-003 no text in a body holds a character PostgreSQL cannot store', () => {
  const items = (answer: Answer) =>
    JSON.parse(answer.body).errors.map((item: { field: unknown; code: string }) => [
      item.field,
      item.code,
    ])
  const post = (body: string, contentType = 'application/json') =>
    send(
      'POST',
      '/api/v1/__test__/body-echo',
      { 'Content-Type': contentType, 'Accept': 'application/json' },
      body
    )

  test('T-SEC-003 every operation answers 422 invalid_character to a NUL and writes no session', async ({
    assert,
  }) => {
    const operations = bodyOperations().filter(
      (operation) => !RAW_BODY_OPERATIONS.has(operation.name ?? '')
    )
    assert.isAbove(operations.length, 40)
    const before = await sessionCount()

    for (const { method, path } of operations) {
      const answer = await send(
        method,
        path,
        { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        JSON.stringify({ note: 'a\u0000b' })
      )
      assert.equal(answer.status, 422, `${method} ${path}`)
      assert.equal(JSON.parse(answer.body).code, 'VALIDATION_FAILED', `${method} ${path}`)
      assert.deepEqual(items(answer), [['note', 'invalid_character']], `${method} ${path}`)
    }
    assert.equal(await sessionCount(), before)
  })

  test('T-SEC-003 each such field is named by its path, nested ones and names included', async ({
    assert,
  }) => {
    const answer = await post(
      JSON.stringify({
        'title': '\u0000',
        'variants': [{ sku: 'ok' }, { sku: 'b\u0000' }],
        'address': { area_tole: 'Thamel\u0000' },
        'a\u0000b': 1,
        'half': 'half an emoji \ud83d',
        'fine': 'tab\tand\nnew line, a whole \ud83d\ude00',
      })
    )
    assert.equal(answer.status, 422)
    assert.sameDeepMembers(items(answer), [
      ['title', 'invalid_character'],
      ['variants.1.sku', 'invalid_character'],
      ['address.area_tole', 'invalid_character'],
      ['half', 'invalid_character'],
      [null, 'invalid_character'],
    ])
    assert.isFalse(answer.body.includes('\\u0000'), 'the answer repeats a NUL')
  })

  test('T-SEC-003 a form body is read the same way', async ({ assert }) => {
    const answer = await post('note=a%00b', 'application/x-www-form-urlencoded')
    assert.equal(answer.status, 422)
    assert.deepEqual(items(answer), [['note', 'invalid_character']])
  })

  test('T-SEC-003 a body nested too deep to parse is 422 malformed_json, not a 500', async ({
    assert,
  }) => {
    const nested = (depth: number, text: string) =>
      `{"a":${'['.repeat(depth)}"${text}"${']'.repeat(depth)}}`
    const tooDeep = await post(nested(100_000, 'x'))
    assert.equal(tooDeep.status, 422)
    assert.deepEqual(items(tooDeep), [[null, 'malformed_json']])
    // One that parses is searched for a NUL, and a path too long to name is null.
    const deep = await post(nested(500, '\\u0000'))
    assert.equal(deep.status, 422)
    assert.deepEqual(items(deep), [[null, 'invalid_character']])
  })

  test('T-SEC-003 control characters that text may hold, and an escaped backslash, pass', async ({
    assert,
  }) => {
    for (const body of [{ note: 'a\tb\nc \ud83d\ude00' }, { note: '\\u0000' }]) {
      const answer = await post(JSON.stringify(body))
      assert.equal(answer.status, 403, JSON.stringify(body))
    }
  })
})
