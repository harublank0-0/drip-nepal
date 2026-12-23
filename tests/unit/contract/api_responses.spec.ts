import { test } from '@japa/runner'
import { Contract } from '#tests/support/contract'

/*
 * T-API-001: what the functional suite's check of every `/api/v1` response says of a wrong one
 * (tests/support/contract.ts), on a contract of three operations.
 */
const SPEC = `
openapi: 3.1.0
paths:
  /api/v1/things/{thingId}:
    get:
      operationId: getThing
      responses:
        '200':
          content:
            application/json:
              schema: { $ref: '#/components/schemas/ThingResponse' }
        '404': { $ref: '#/components/responses/NotFound' }
    delete:
      operationId: deleteThing
      responses:
        '204': { description: Gone }
  /api/v1/things/first:
    get:
      operationId: getFirstThing
      responses:
        '200': { content: { image/webp: {} } }
components:
  responses:
    NotFound:
      content:
        application/problem+json:
          schema: { $ref: '#/components/schemas/Problem' }
  schemas:
    ThingResponse:
      type: object
      additionalProperties: false
      required: [data]
      properties:
        data:
          type: object
          additionalProperties: false
          required: [id, made_at]
          properties:
            id: { type: string, format: uuid }
            made_at: { type: [string, 'null'], format: date-time }
    Problem:
      type: object
      additionalProperties: false
      required: [code]
      properties: { code: { type: string } }
`

const ID = '0199f6ce-0000-7000-8000-000000000001'
const THING = `/api/v1/things/${ID}`
const PROBLEM = 'application/problem+json'

test.group('T-API-001 the check of a response against the contract', (group) => {
  let contract: Contract
  group.setup(() => {
    contract = new Contract(SPEC)
  })

  const answer = (
    status: number,
    body: unknown,
    contentType: string | null = 'application/json'
  ) => ({
    status,
    contentType,
    body: body === undefined ? '' : JSON.stringify(body),
  })

  test('a response the contract describes is right: {$self}')
    .with(['a body', 'a null', 'a problem', 'no body', 'a picture', 'an unknown path'])
    .run(({ assert }, which) => {
      const right = {
        'a body': [
          'GET',
          THING,
          answer(
            200,
            { data: { id: ID, made_at: '2026-12-23T04:00:00.000Z' } },
            'application/json; charset=utf-8'
          ),
        ],
        'a null': ['GET', THING, answer(200, { data: { id: ID, made_at: null } })],
        'a problem': ['GET', THING, answer(404, { code: 'NOT_FOUND' }, PROBLEM)],
        'no body': ['DELETE', THING, answer(204, undefined, null)],
        'a picture': ['GET', '/api/v1/things/first', answer(200, undefined, 'image/webp')],
        'an unknown path': ['GET', '/api/v1/nothing', answer(404, { code: 'NOT_FOUND' }, PROBLEM)],
      }[which] as [string, string, ReturnType<typeof answer>]
      assert.isNull(contract.problemOf(...right))
    })

  test('a response the contract does not describe is named', ({ assert }) => {
    const data = { id: ID, made_at: null }
    const cases: [string, string, ReturnType<typeof answer>, RegExp][] = [
      ['GET', THING, answer(200, { data: { ...data, owner_id: ID } }), /\/data .*"owner_id"/],
      ['GET', THING, answer(200, { data: { id: ID } }), /\/data .*'made_at'/],
      ['GET', THING, answer(200, { data: { ...data, id: 7 } }), /\/data\/id must be string/],
      ['GET', THING, answer(200, { data: { ...data, id: 'one' } }), /\/data\/id .*uuid/],
      ['GET', THING, answer(200, { data, metadata: {} }), /\(body\) .*"metadata"/],
      ['GET', THING, answer(404, { code: 'NOT_FOUND' }), /documents application\/problem\+json/],
      ['GET', THING, answer(404, { code: 'NOT_FOUND', stack: 'x' }, PROBLEM), /"stack"/],
      ['GET', THING, answer(409, { code: 'CONFLICT' }, PROBLEM), /getThing documents no 409/],
      ['DELETE', THING, answer(204, { data }), /deleteThing documents no body/],
      ['GET', '/api/v1/things/first', answer(200, { data }), /getFirstThing documents image/],
      ['POST', THING, answer(200, { data }), /no operation/],
      ['GET', '/api/v1/nothing', answer(200, { data }), /no operation/],
    ]
    for (const [method, path, response, expected] of cases) {
      assert.match(contract.problemOf(method, path, response) ?? 'right', expected)
    }
  })
})
