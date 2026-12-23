import type { Logger } from '@adonisjs/core/logger'
import { NestSMS, NestSmsError, normalizeNepalMobile } from '@harublank0-0/nest-sms-sdk'
import { PortAdapter } from '#modules/platform/ports/port_adapter'
import type { CallContext } from '#modules/platform/ports/call_context'
import {
  SmsNotSent,
  type SmsFailure,
  type SmsMessage,
  type SmsSender,
  type SmsSent,
} from '#modules/platform/ports/sms_sender'

/*
 * The `SmsSender` adapter over Nest SMS (docs/03 §11.5).
 *
 * - Never inside a transaction: `guard` throws first (docs/03 §11.4, T-ARCH-003).
 * - `allowed` is the set of numbers that may be texted, in E.164: the test
 *   numbers in every environment but production, where it is null (every
 *   number). It is checked here, before the SDK is called, so no other code
 *   path can text a real customer from a development or staging system.
 * - One `provider.call` line per send: the template, the outcome, a reason on
 *   failure and the duration; never the number, the text, the key or the
 *   provider's own message, which can quote them (docs/09 §7.2, §7.4).
 * - A text is never sent twice, so whatever is not known for certain is
 *   `in_doubt` (`smsFailureOf`). The SDK does not retry by itself.
 */
export type NestSmsClient = Pick<NestSMS, 'sms'>

// The one place that makes a client (docs/09 §2.4): the SDK's own limit is below the caller's.
export const nestClientFor = (settings: { apiKey: string; baseUrl: string }): NestSmsClient =>
  NestSMS.createClient({ ...settings, timeoutMs: 15_000 })

// Who may be texted: everyone in production alone (null), the test numbers anywhere else.
export const allowedNumbers = (appEnv: string, testNumbers: ReadonlySet<string>) =>
  appEnv === 'production' ? null : testNumbers

// A code of Nest's goes into a reason only when it looks like one.
const CODE = /^[A-Z][A-Z_]{1,58}$/
// The codes the SDK makes up when Nest gave none.
const NOT_NESTS_OWN: ReadonlySet<string> = new Set(['INVALID_RESPONSE', 'UNKNOWN_ERROR'])
// The daily and monthly limits of the account: nothing changes until the next day or month.
const PROVIDER_LIMIT = /^(DAILY|MONTHLY)_SMS_LIMIT_/

const reasonOfCode = (code: string) => (CODE.test(code) ? code.toLowerCase() : 'provider_refused')

/*
 * What a thrown value says about the text. Only an answer that shows nothing
 * went out is `retryable` or `refused`; the rest is `in_doubt`. The SDK's
 * `retryable` is trusted for `NETWORK_ERROR` alone, where it means that no
 * connection was opened.
 */
export function smsFailureOf(error: unknown): { kind: SmsFailure; reason: string } {
  if (!(error instanceof NestSmsError)) return { kind: 'in_doubt', reason: 'unexpected_error' }
  const { code, status } = error
  if (code === 'NETWORK_ERROR') {
    return error.retryable
      ? { kind: 'retryable', reason: 'connection_failed' }
      : { kind: 'in_doubt', reason: 'network_error' }
  }
  if (code === 'TIMEOUT' || code === 'ABORTED' || code === 'INVALID_RESPONSE') {
    return { kind: 'in_doubt', reason: code.toLowerCase() }
  }
  if (status === 429) {
    return PROVIDER_LIMIT.test(code)
      ? { kind: 'refused', reason: 'provider_limit' }
      : { kind: 'retryable', reason: 'rate_limited' }
  }
  if (status >= 400 && status < 500 && status !== 408 && !NOT_NESTS_OWN.has(code)) {
    // The key, the account, the balance or the sender ID: the operator has to act, then it goes.
    const account = status === 401 || status === 402 || status === 403
    if (account && code !== 'TEST_NUMBER_NOT_ALLOWED') {
      return { kind: 'retryable', reason: `account_${reasonOfCode(code)}` }
    }
    return { kind: 'refused', reason: reasonOfCode(code) }
  }
  return { kind: 'in_doubt', reason: status >= 500 ? 'server_error' : 'unexpected_answer' }
}

// One line per send; the fields hold nothing about the recipient or the words.
function logCall(
  logger: Logger,
  call: {
    provider: string
    template: string
    requestId: string | null
    started: number
    outcome: 'sent' | SmsFailure
    reason?: string
  }
) {
  const fields = {
    provider: call.provider,
    operation: 'send',
    template: call.template,
    outcome: call.outcome,
    ...(call.reason ? { reason: call.reason } : {}),
    duration_ms: Math.round(performance.now() - call.started),
    request_id: call.requestId,
  }
  if (call.outcome === 'sent') logger.info(fields, 'provider.call')
  else logger.warn(fields, 'provider.call')
}

export class NestSmsSender extends PortAdapter implements SmsSender {
  protected readonly adapterName = 'NestSmsSender'

  constructor(
    private readonly client: NestSmsClient,
    private readonly logger: Logger,
    private readonly allowed: ReadonlySet<string> | null
  ) {
    super()
  }

  async send(message: SmsMessage, ctx: CallContext): Promise<SmsSent> {
    this.guard('send')
    const started = performance.now()
    const log = (outcome: 'sent' | SmsFailure, reason?: string) =>
      logCall(this.logger, {
        provider: 'nest_sms',
        template: message.template,
        requestId: ctx.requestId,
        started,
        outcome,
        reason,
      })
    const fail = (kind: SmsFailure, reason: string) => {
      log(kind, reason)
      return new SmsNotSent(kind, reason)
    }

    // A 96 number is a Nepali mobile that Nest cannot text.
    const digits = normalizeNepalMobile(message.toE164)
    if (digits === null) throw fail('refused', 'number_not_supported')
    if (this.allowed && !this.allowed.has(`+977${digits}`)) {
      throw fail('refused', 'not_on_test_list')
    }

    const timeout = AbortSignal.timeout(ctx.timeoutMs)
    let result
    try {
      result = await this.client.sms.send(
        { to: digits, message: message.text, message_type: 'transactional' },
        { signal: ctx.signal ? AbortSignal.any([timeout, ctx.signal]) : timeout }
      )
    } catch (error) {
      const failure = smsFailureOf(error)
      throw fail(failure.kind, failure.reason)
    }

    // Nest answers a success that names a number it skipped: that text is not coming.
    if (
      result.total_accepted === 0 ||
      (result.skipped_numbers?.length ?? 0) > 0 ||
      (result.invalid_recipients ?? 0) > 0
    ) {
      throw fail('refused', 'number_refused')
    }
    log('sent')
    return { providerMessageId: result.message_id ?? result.batch_id ?? null }
  }
}

/*
 * The sender when no Nest SMS key is configured: every send fails retryably
 * and says why. `order_sms_enabled` is off by default, so this shows only when
 * someone turns it on without a key; the dead letters then raise the alert.
 */
export class UnconfiguredSmsSender extends PortAdapter implements SmsSender {
  protected readonly adapterName = 'UnconfiguredSmsSender'

  constructor(private readonly logger: Logger) {
    super()
  }

  async send(message: SmsMessage, ctx: CallContext): Promise<SmsSent> {
    this.guard('send')
    logCall(this.logger, {
      provider: 'none',
      template: message.template,
      requestId: ctx.requestId,
      started: performance.now(),
      outcome: 'retryable',
      reason: 'not_configured',
    })
    throw new SmsNotSent('retryable', 'not_configured')
  }
}
