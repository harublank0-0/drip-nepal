/*
|--------------------------------------------------------------------------
| Environment cross-field policy
|--------------------------------------------------------------------------
|
| The schema in start/env_schema.ts checks each variable on its own. These
| rules check combinations (docs/09 §6.2). Every broken rule adds one line,
| and start/env.ts throws them together so a failed boot lists them all.
|
| A pure function over plain values so T-ARCH-024 can break one rule per
| case. Key material arrives as base64 strings, compared, never printed.
|
*/

import { createHash } from 'node:crypto'
import { toNepalMobileE164 } from '#shared/format/phone'

export type EnvPolicyValues = {
  NODE_ENV: 'development' | 'production' | 'test'
  APP_ENV: 'development' | 'test' | 'staging' | 'production'
  LOG_LEVEL: string
  APP_URL: string
  APP_RELEASE?: string
  TRUSTED_PROXY_CIDRS?: string
  SESSION_DRIVER: string
  DB_DATABASE: string
  DB_MIGRATOR_USER?: string
  DB_MIGRATOR_PASSWORD?: boolean
  DB_SSL: boolean
  DB_DEBUG?: boolean
  DATA_ENCRYPTION_KEY_IDS: string[]
  DATA_ENCRYPTION_ACTIVE_KEY_ID: string
  SENTRY_DSN?: string
  COURIER_CALLBACK_KEY_IDS?: string[]
  COURIER_CALLBACK_ACTIVE_KEY_ID?: string
  COURIER_URLS?: Record<string, string | undefined>
  SMTP_HOST?: string
  SMTP_USERNAME?: string
  SMTP_PASSWORD?: boolean
  MAIL_FROM_ADDRESS?: string
  // Text messages (docs/09 §6.1): whether the key is set, the URL and the test numbers as written.
  NEST_SMS_API_KEY?: boolean
  NEST_SMS_BASE_URL?: string
  SMS_TEST_NUMBERS?: string
  // Object storage (docs/09 §6.1): the names and URLs, and whether the secret is set.
  STORAGE?: Record<string, string | boolean | undefined>
  // Base64 of every key that must differ from the others in staging and prod.
  KEYS: Record<string, string | undefined>
}

// Whether a URL has a scheme and a host alone: no sign-in, path, query or fragment.
function isOrigin(value: string) {
  const url = URL.parse(value)
  return url !== null && url.href === `${url.origin}/`
}

/*
 * SHA-256 of every key value committed in .env.example and .env.test,
 * including the fixed test APP_KEY. They are public, so staging and
 * production refuse them (the "default secrets" half of T-SEC-025, docs/09
 * §6.5). Compared by hash so the values are not repeated here; T-ARCH-024
 * checks that this list covers every key in those files.
 */
export const PUBLIC_KEY_SHA256 = new Set([
  'f37eb54e4f00bf2b839536ea8b2ab534fc2d08f720e73698d36c9b8547875c08',
  '8d59c08957be19c18017166c1e14f627756ef456650554f34bd1331658e6d30a',
  'e91989969e295c6a2bb3486adda0cabac0b86930ca0f1a523c646852280ec6b4',
  '6dabadb45cdc8c503eca4802bb883b6221993953617e7caf588637bd08bce8cb',
  '1231c4d33a848d90e66b2d6f89d741c09eb7a9216a366fffd87b1080b586a51d',
  '4e765632993479ce90d4b9b1c098d8e975a562ee9e0fc02f42cbefd8b234ce40',
  'ab0f8276cb14759e05896b21e9ef3f36db5d789af1683aac45940942e8ad0d6c',
  'f7395cfa5a8fb6aa0a92e880176b97e8f7a9306d57568e97981a3168a5fe27a4',
  '167f93adb736fe17f5a33222aea419df2cb34529e3273b971f6a168cfcbcdbcd',
  '7ff8c706a076eb4b7ce4cddc18ccad3f3edd1a58e564a44860c5caab9600a3de',
  '9295bcf965636ef565cfafb190eefb3fbfb29907dab3ee5a15ae4424ea75dd0b',
  'f7695ff1d654c181b94c13a302413705866eb776616d4ce5101e57b520a9f357',
  '69752d06e87c36093bdbb6abdfd6f70612074fe0f3c3c04093bbeece9af4af3b',
  'bba1bb00a54a53c4759fbf6e4df36a70dd593c38d1c1f05169b00be62fe6766e',
  'ddc8bdc7c074174845cd9faa6c0b9aa6d78a714ef89d127f9b7d03ced1e5af15',
  'e543fc21c583971aca82b5e175efa4808d5bcd1c8937b6df26949296536be362',
  '5673ca7214c7d46418a146c18bfae2ff2801946a50ed24a5e0f7a7f528ea24e6',
  '7fc5ea6fe88020ee874bf59d1951744d945bf6bca1ec315f9198b5098752db2b',
  '91378658ae9a2c5a4486253b5bb71c55beb3b7fd36c74f77b94466b113e46f95',
])

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')

const NODE_ENV_FOR = {
  development: 'development',
  test: 'test',
  staging: 'production',
  production: 'production',
} as const

export function environmentPolicyViolations(values: EnvPolicyValues): string[] {
  const violations: string[] = []
  const deployed = values.APP_ENV === 'staging' || values.APP_ENV === 'production'

  if (NODE_ENV_FOR[values.APP_ENV] !== values.NODE_ENV) {
    violations.push(
      `APP_ENV=${values.APP_ENV} needs NODE_ENV=${NODE_ENV_FOR[values.APP_ENV]} (docs/09 §6.1)`
    )
  }

  // Tests must never reach the development database (RF-32).
  if (values.NODE_ENV === 'test' && !values.DB_DATABASE.endsWith('_test')) {
    violations.push('DB_DATABASE must end in _test when NODE_ENV=test (RF-32)')
  }

  if (!values.DATA_ENCRYPTION_KEY_IDS.includes(values.DATA_ENCRYPTION_ACTIVE_KEY_ID)) {
    violations.push('DATA_ENCRYPTION_ACTIVE_KEY_ID is not an ID in DATA_ENCRYPTION_KEYS')
  }

  // Courier callbacks (docs/04a §9.14): a ring needs its active key, and production needs both.
  const callbackIds = values.COURIER_CALLBACK_KEY_IDS ?? []
  if (callbackIds.length > 0 || values.COURIER_CALLBACK_ACTIVE_KEY_ID) {
    if (
      !values.COURIER_CALLBACK_ACTIVE_KEY_ID ||
      !callbackIds.includes(values.COURIER_CALLBACK_ACTIVE_KEY_ID)
    ) {
      violations.push('COURIER_CALLBACK_ACTIVE_KEY_ID is not an ID in COURIER_CALLBACK_KEYS')
    }
  } else if (values.APP_ENV === 'production') {
    violations.push(
      'COURIER_CALLBACK_KEYS and COURIER_CALLBACK_ACTIVE_KEY_ID are required in production'
    )
  }
  for (const [name, url] of Object.entries(values.COURIER_URLS ?? {})) {
    if (url && !url.startsWith('https://')) violations.push(`${name} must use https://`)
  }

  if (values.SENTRY_DSN && !values.KEYS.HMAC_KEY_TELEMETRY) {
    violations.push('HMAC_KEY_TELEMETRY is required when SENTRY_DSN is set (docs/09 §5.6)')
  }

  /*
   * Object storage (docs/09 §6.1, R1-S part 2d): all of it or none of it,
   * so a half-configured store fails at boot rather than at the first
   * upload; staging and production need it, over https.
   */
  const storage = values.STORAGE ?? {}
  const storageSet = Object.entries(storage).filter(([, value]) => Boolean(value))
  if (storageSet.length > 0 && storageSet.length < Object.keys(storage).length) {
    const missing = Object.keys(storage).filter((name) => !storage[name])
    violations.push(`Object storage is partly configured; set ${missing.join(', ')} (docs/09 §6.1)`)
  }
  if (deployed && storageSet.length === 0) {
    violations.push('S3_* and MEDIA_PUBLIC_URL are required in staging and production')
  }
  for (const name of ['S3_ENDPOINT', 'MEDIA_PUBLIC_URL']) {
    const url = storage[name]
    if (deployed && typeof url === 'string' && !url.startsWith('https://')) {
      violations.push(`${name} must use https:// in staging and production`)
    }
  }

  // A process that sends email needs a sender address (docs/09 §6.1).
  if (values.SMTP_HOST && !values.MAIL_FROM_ADDRESS) {
    violations.push('MAIL_FROM_ADDRESS is required when SMTP_HOST is set (docs/09 §6.1)')
  }

  // Nest SMS (docs/09 §6.1): the key and the URL are useless apart, and the key goes over https.
  if (Boolean(values.NEST_SMS_API_KEY) !== Boolean(values.NEST_SMS_BASE_URL)) {
    violations.push('NEST_SMS_API_KEY and NEST_SMS_BASE_URL are set together or not at all')
  }
  if (deployed && values.NEST_SMS_BASE_URL && !values.NEST_SMS_BASE_URL.startsWith('https://')) {
    violations.push('NEST_SMS_BASE_URL must use https:// in staging and production')
  }
  // The SDK refuses anything more at start, where it would stop every job and not only the texts.
  if (values.NEST_SMS_BASE_URL && !isOrigin(values.NEST_SMS_BASE_URL)) {
    violations.push('NEST_SMS_BASE_URL must be an origin only, such as https://sms.example.com')
  }
  const testNumbers = (values.SMS_TEST_NUMBERS ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
  // The message names no entry: it may be somebody's number.
  if (testNumbers.some((entry) => toNepalMobileE164(entry) === null)) {
    violations.push('SMS_TEST_NUMBERS must hold Nepali mobile numbers only, comma-separated')
  }
  if (values.APP_ENV === 'production' && testNumbers.length > 0) {
    violations.push('SMS_TEST_NUMBERS must be unset in production, where it would be ignored')
  }

  if (deployed) {
    if (values.SMTP_USERNAME && !values.SMTP_PASSWORD) {
      violations.push(
        'SMTP_PASSWORD is required when SMTP_USERNAME is set in staging and production (docs/09 §6.1)'
      )
    }
    if (values.SESSION_DRIVER !== 'database') {
      violations.push('SESSION_DRIVER must be database in staging and production')
    }
    if (values.LOG_LEVEL === 'trace' || values.LOG_LEVEL === 'debug') {
      violations.push('LOG_LEVEL must not be trace or debug in staging and production')
    }
    if (values.DB_DEBUG) {
      violations.push('DB_DEBUG must be off in staging and production (RF-26)')
    }
    if (values.DB_MIGRATOR_USER || values.DB_MIGRATOR_PASSWORD) {
      violations.push('DB_MIGRATOR_USER and DB_MIGRATOR_PASSWORD are for tests only')
    }
    if (!values.APP_URL.startsWith('https://')) {
      violations.push('APP_URL must use https:// in staging and production')
    }
    if (!values.APP_RELEASE) {
      violations.push('APP_RELEASE must be set in staging and production')
    }
    // Without them every visitor has the proxy's address, and the limits per network are the site's.
    if (!(values.TRUSTED_PROXY_CIDRS ?? '').split(',').some((cidr) => cidr.trim())) {
      violations.push('TRUSTED_PROXY_CIDRS is required in staging and production (docs/11 §3.4)')
    }
    // Every key does one job; a shared key would tie their exposures together (docs/07 §5.5).
    const seen = new Map<string, string>()
    for (const [name, value] of Object.entries(values.KEYS)) {
      if (!value) continue
      if (PUBLIC_KEY_SHA256.has(sha256(value))) {
        violations.push(`${name} is a committed placeholder key, never for staging or production`)
      }
      const first = seen.get(value)
      if (first) violations.push(`${name} must differ from ${first} in staging and production`)
      else seen.set(value, name)
    }
  }

  if (values.APP_ENV === 'production' && !values.DB_SSL) {
    violations.push('DB_SSL must be true in production (docs/07 §5.5)')
  }

  return violations
}
