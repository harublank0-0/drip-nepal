/*
 * `logistics_accounts.environment` (docs/04a §9.9): the values of
 * `logistics_accounts_environment_check`, in its order. T-ARCH-011 fails if
 * the two differ (docs/04 §2.4).
 */
export const LOGISTICS_ENVIRONMENTS = ['sandbox', 'production'] as const
export type LogisticsEnvironment = (typeof LOGISTICS_ENVIRONMENTS)[number]

/*
 * Whether an account of this environment is used where the app runs as `appEnv`: production moves
 * real parcels, so only a production account serves there. Staging is `NODE_ENV=production` too and
 * talks to the courier's demo host (docs/03 §11.6), so this asks `APP_ENV`, never `NODE_ENV`.
 */
export const environmentServes = (environment: string, appEnv: string) =>
  appEnv !== 'production' || environment === 'production'
