import app from '@adonisjs/core/services/app'
import type { CallContext } from '#modules/platform/ports/call_context'
import { PortAdapter } from '#modules/platform/ports/port_adapter'
import {
  SmsNotSent,
  SmsSender,
  type SmsFailure,
  type SmsMessage,
  type SmsSent,
} from '#modules/platform/ports/sms_sender'

/*
 * The capturing `SmsSender` of docs/03 §11.1 and docs/10 §3.6, as the email one
 * (tests/support/email.ts): it keeps each message instead of sending it. Like
 * the real adapter it extends `PortAdapter`, so a send inside a `withTx`
 * transaction throws (T-ARCH-003). `failNext` makes the next sends fail with
 * `SmsNotSent`; `throwNext` makes the next one throw any other error, as a bug
 * would. `calls` counts every send that reached the fake, failed ones too.
 *
 *   const texts = captureTexts()   // in group.each.setup, returning texts.restore
 *   texts.fake.failNext('retryable')
 */
export class CapturingSmsSender extends PortAdapter implements SmsSender {
  protected readonly adapterName = 'CapturingSmsSender'
  readonly sent: SmsMessage[] = []
  readonly contexts: CallContext[] = []
  calls = 0
  // Run while a send is in flight, for a test that changes the row meanwhile.
  during: (() => Promise<unknown>) | null = null
  // The provider's ID of the next sends, when a test chooses it.
  providerMessageId: string | null = null
  #failures: Error[] = []

  failNext(kind: SmsFailure, options: { times?: number; reason?: string } = {}) {
    for (let n = 0; n < (options.times ?? 1); n++) {
      this.#failures.push(new SmsNotSent(kind, options.reason ?? 'timeout'))
    }
    return this
  }

  throwNext(error: Error) {
    this.#failures.push(error)
    return this
  }

  async send(message: SmsMessage, ctx: CallContext): Promise<SmsSent> {
    this.guard('send')
    this.calls += 1
    this.contexts.push(ctx)
    await this.during?.()
    const failure = this.#failures.shift()
    if (failure) throw failure
    this.sent.push(message)
    return { providerMessageId: this.providerMessageId ?? `fake-${this.sent.length}` }
  }
}

// Binds a fresh capturing fake to the `SmsSender` port; `restore` puts the real adapter back.
export function captureTexts() {
  const fake = new CapturingSmsSender()
  app.container.swap(SmsSender, () => fake)
  return { fake, restore: () => app.container.restore(SmsSender) }
}
