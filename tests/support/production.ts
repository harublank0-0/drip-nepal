import app from '@adonisjs/core/services/app'
import { runtime } from '#config/runtime'

/*
 * Runs `run` as a deployed app would. Staging and production both run `NODE_ENV=production`, so
 * `app.inProduction` is true in both (a getter: an own property shadows it); `APP_ENV` tells them
 * apart.
 */
async function deployedAs<T>(appEnv: 'staging' | 'production', run: () => Promise<T>): Promise<T> {
  const before = runtime.appEnv
  Object.defineProperty(app, 'inProduction', { configurable: true, get: () => true })
  runtime.appEnv = appEnv
  try {
    return await run()
  } finally {
    runtime.appEnv = before
    Reflect.deleteProperty(app, 'inProduction')
  }
}

export const inProductionMode = <T>(run: () => Promise<T>) => deployedAs('production', run)
export const onStaging = <T>(run: () => Promise<T>) => deployedAs('staging', run)
