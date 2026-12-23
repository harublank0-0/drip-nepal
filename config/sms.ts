import env from '#start/env'
import { toNepalMobileE164 } from '#shared/format/phone'

/*
 * Text messages through Nest SMS (docs/03 §11.5, docs/09 §6.1). The
 * `SmsSender` adapter builds its client from `nest`; while the key or the URL
 * is unset, the binding refuses every send (providers/ports_provider.ts).
 * `testNumbers` are the only numbers that are texted outside production, in
 * E.164. start/env_policy.ts refuses an entry that is no Nepali mobile.
 */
const apiKey = env.get('NEST_SMS_API_KEY')
const baseUrl = env.get('NEST_SMS_BASE_URL')

export const sms = {
  nest: apiKey && baseUrl ? { apiKey, baseUrl } : null,
  testNumbers: new Set(
    (env.get('SMS_TEST_NUMBERS') ?? '')
      .split(',')
      .map((entry) => toNepalMobileE164(entry))
      .filter((entry) => entry !== null)
  ) as ReadonlySet<string>,
}
