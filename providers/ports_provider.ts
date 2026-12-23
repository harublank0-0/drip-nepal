import type { ApplicationService } from '@adonisjs/core/types'
import { NestSMS } from '@harublank0-0/nest-sms-sdk'
import { objectStorage } from '#config/object_storage'
import { runtime } from '#config/runtime'
import { sms } from '#config/sms'
import { EmailSender } from '#modules/platform/ports/email_sender'
import { ObjectStorage } from '#modules/platform/ports/object_storage'
import { SmsSender } from '#modules/platform/ports/sms_sender'
import {
  S3ObjectStorage,
  UnconfiguredObjectStorage,
  s3ClientFor,
} from '#modules/platform/providers/s3_object_storage'
import { emailSenderFor } from '#modules/platform/providers/mail_email_sender'
import {
  NestSmsSender,
  UnconfiguredSmsSender,
  allowedNumbers,
} from '#modules/platform/providers/nest_sms_sender'

/*
 * Binds each port to its adapter from configuration (docs/03 §11.1, docs/09
 * §1.2): code resolves the port from the container, and a test swaps the
 * binding (`app.container.swap`) for a fake without a code branch. A new
 * adapter per resolution, never a global singleton (docs/09 §3.13).
 */
export default class PortsProvider {
  constructor(protected app: ApplicationService) {}

  register() {
    this.app.container.bind(EmailSender, async (resolver) => {
      const mail = await resolver.make('mail.manager')
      const logger = await resolver.make('logger')
      return emailSenderFor(mail.use(), runtime.appEnv, logger)
    })
    // One Nest SMS client per process (config/sms.ts), or a sender that refuses every send.
    const nest = sms.nest
      ? NestSMS.createClient({
          apiKey: sms.nest.apiKey.release(),
          baseUrl: sms.nest.baseUrl,
          timeoutMs: 15_000,
        })
      : null
    const allowed = allowedNumbers(runtime.appEnv, sms.testNumbers)
    this.app.container.bind(SmsSender, async (resolver) => {
      const logger = await resolver.make('logger')
      if (!nest) return new UnconfiguredSmsSender(logger)
      return new NestSmsSender(nest, logger, allowed)
    })
    // One S3 client per process (config/object_storage.ts), or a store that refuses every call.
    const settings = objectStorage
    const client = settings
      ? s3ClientFor({
          endpoint: settings.endpoint,
          region: settings.region,
          accessKeyId: settings.accessKeyId,
          secretAccessKey: settings.secretAccessKey.release(),
        })
      : null
    this.app.container.bind(ObjectStorage, async (resolver) => {
      const logger = await resolver.make('logger')
      if (!settings || !client) return new UnconfiguredObjectStorage(logger)
      return new S3ObjectStorage(client, settings.buckets, logger)
    })
  }
}
