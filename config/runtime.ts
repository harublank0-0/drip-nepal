import env from '#start/env'

const appEnv = env.get('APP_ENV')

/*
 * Which deployment and which build this process is, for log lines, the
 * tracker's tags and /health/live (docs/09 §5.6, §7.1). Staging and
 * production both run NODE_ENV=production; APP_ENV tells them apart.
 * `secureCookies`: both are served over HTTPS (docs/07 §3.1), so the cookies
 * they set are `Secure`; the session and the guest cart cookie read it.
 */
export const runtime = {
  appEnv,
  release: env.get('APP_RELEASE') ?? null,
  secureCookies: appEnv === 'staging' || appEnv === 'production',
}
