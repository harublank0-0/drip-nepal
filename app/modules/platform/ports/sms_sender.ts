import type { CallContext } from '#modules/platform/ports/call_context'

/*
 * The `SmsSender` port (docs/03 §11.1, §11.5), used by the notifications
 * module. The adapter is bound in the container (providers/ports_provider.ts),
 * so tests swap in a capturing fake without a code branch. An abstract class,
 * because the container needs a runtime token. Transactional texts only.
 */
export type SmsMessage = {
  toE164: string
  text: string
  // The template name, as `notification_deliveries.template` stores it.
  template: string
}

export type SmsSent = { providerMessageId: string | null }

/*
 * How a text failed (docs/05 §8.14: a text is never sent twice, rather none):
 * - `retryable`: it surely did not go out, and a later try may work;
 * - `refused`: it did not go out, and a retry cannot help;
 * - `in_doubt`: it may have gone out. It is never sent again.
 */
export type SmsFailure = 'retryable' | 'refused' | 'in_doubt'

// A send without a confirmed result. The message holds no number and no text.
export class SmsNotSent extends Error {
  constructor(
    readonly kind: SmsFailure,
    readonly reason: string
  ) {
    super(`Text not sent (${kind}): ${reason}`)
    this.name = 'SmsNotSent'
  }
}

export abstract class SmsSender {
  abstract send(message: SmsMessage, ctx: CallContext): Promise<SmsSent>
}
