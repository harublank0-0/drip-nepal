import { test } from '@japa/runner'
import { NestSmsError } from '@harublank0-0/nest-sms-sdk'
import { allowedNumbers, smsFailureOf } from '#modules/platform/providers/nest_sms_sender'

/*
 * T-NOT-011, what each answer of Nest SMS says about a text (docs/03 §11.5;
 * docs/05 §8.14): `retryable` and `refused` only where nothing went out, and
 * `in_doubt`, never sent again, for everything else.
 */

const nest = (status: number, code: string, retryable = false) =>
  new NestSmsError({ status, code, retryable, reason: 'call 9841234567 back' })

test.group('T-NOT-011 the answers of Nest SMS', () => {
  test('T-NOT-011 {label} is {kind}, {reason}')
    .with([
      {
        label: 'no connection opened',
        error: nest(0, 'NETWORK_ERROR', true),
        kind: 'retryable',
        reason: 'connection_failed',
      },
      {
        label: 'a connection that broke',
        error: nest(0, 'NETWORK_ERROR'),
        kind: 'in_doubt',
        reason: 'network_error',
      },
      { label: 'a timeout', error: nest(0, 'TIMEOUT'), kind: 'in_doubt', reason: 'timeout' },
      { label: 'an aborted call', error: nest(0, 'ABORTED'), kind: 'in_doubt', reason: 'aborted' },
      {
        label: 'an odd answer with 200',
        error: nest(200, 'INVALID_RESPONSE'),
        kind: 'in_doubt',
        reason: 'invalid_response',
      },
      {
        label: "a proxy's 429",
        error: nest(429, 'INVALID_RESPONSE', true),
        kind: 'in_doubt',
        reason: 'invalid_response',
      },
      {
        label: "a proxy's 403",
        error: nest(403, 'INVALID_RESPONSE'),
        kind: 'in_doubt',
        reason: 'invalid_response',
      },
      {
        label: 'the daily limit',
        error: nest(429, 'DAILY_SMS_LIMIT_REACHED'),
        kind: 'refused',
        reason: 'provider_limit',
      },
      {
        label: 'the monthly limit',
        error: nest(429, 'MONTHLY_SMS_LIMIT_EXCEEDED'),
        kind: 'refused',
        reason: 'provider_limit',
      },
      {
        label: 'a rate limit',
        error: nest(429, 'RATE_LIMIT_EXCEEDED', true),
        kind: 'retryable',
        reason: 'rate_limited',
      },
      {
        label: 'a bad key',
        error: nest(401, 'INVALID_API_KEY'),
        kind: 'retryable',
        reason: 'account_invalid_api_key',
      },
      {
        label: 'an empty wallet',
        error: nest(402, 'INSUFFICIENT_BALANCE'),
        kind: 'retryable',
        reason: 'account_insufficient_balance',
      },
      {
        label: 'a sender ID not allowed',
        error: nest(403, 'SENDER_ID_NOT_ALLOWED'),
        kind: 'retryable',
        reason: 'account_sender_id_not_allowed',
      },
      {
        label: 'a number the test key may not reach',
        error: nest(403, 'TEST_NUMBER_NOT_ALLOWED'),
        kind: 'refused',
        reason: 'test_number_not_allowed',
      },
      {
        label: 'a refused request',
        error: nest(400, 'VALIDATION_ERROR'),
        kind: 'refused',
        reason: 'validation_error',
      },
      {
        label: 'a code that is no code',
        error: nest(400, 'call 9841234567'),
        kind: 'refused',
        reason: 'provider_refused',
      },
      {
        label: 'a 401 without a code',
        error: nest(401, 'UNKNOWN_ERROR'),
        kind: 'in_doubt',
        reason: 'unexpected_answer',
      },
      {
        label: 'a 408',
        error: nest(408, 'REQUEST_TIMEOUT'),
        kind: 'in_doubt',
        reason: 'unexpected_answer',
      },
      {
        label: "Nest's own 500, which the SDK calls retryable",
        error: nest(500, 'INTERNAL_ERROR', true),
        kind: 'in_doubt',
        reason: 'server_error',
      },
      {
        label: 'a 503',
        error: nest(503, 'SERVICE_BLOCKED', true),
        kind: 'in_doubt',
        reason: 'server_error',
      },
      {
        label: 'another error',
        error: new TypeError('to 9841234567'),
        kind: 'in_doubt',
        reason: 'unexpected_error',
      },
    ])
    .run(({ assert }, { error, kind, reason }) => {
      assert.deepEqual(smsFailureOf(error), { kind: kind as never, reason })
    })
})

test.group('T-NOT-012 who may be texted', () => {
  test('T-NOT-012 every number in production alone, and the test numbers in {$self}')
    .with(['development', 'test', 'staging'])
    .run(({ assert }, appEnv) => {
      const testNumbers = new Set(['+9779812344567'])
      assert.strictEqual(allowedNumbers(appEnv, testNumbers), testNumbers)
      assert.isNull(allowedNumbers('production', testNumbers))
    })
})
