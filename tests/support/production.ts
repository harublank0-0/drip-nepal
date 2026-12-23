import app from '@adonisjs/core/services/app'

// Runs `run` as the production app would: `app.inProduction` is a getter, so an own property shadows it.
export async function inProductionMode<T>(run: () => Promise<T>): Promise<T> {
  Object.defineProperty(app, 'inProduction', { configurable: true, get: () => true })
  try {
    return await run()
  } finally {
    Reflect.deleteProperty(app, 'inProduction')
  }
}
