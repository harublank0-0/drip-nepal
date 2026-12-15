/*
|--------------------------------------------------------------------------
| HTTP server entrypoint
|--------------------------------------------------------------------------
|
| The "server.ts" file is the entrypoint for starting the AdonisJS HTTP
| server. Either you can run this file directly or use the "serve"
| command to run this file and monitor file changes
|
*/

await import('reflect-metadata')
const { Ignitor, prettyPrintError } = await import('@adonisjs/core')

/**
 * URL to the application root. AdonisJS need it to resolve
 * paths to file and directories for scaffolding commands
 */
const APP_ROOT = new URL('../', import.meta.url)

/**
 * The importer is used to import files in context of the
 * application.
 */
const IMPORTER = (filePath: string) => {
  if (filePath.startsWith('./') || filePath.startsWith('../')) {
    return import(new URL(filePath, APP_ROOT).href)
  }
  return import(filePath)
}

new Ignitor(APP_ROOT, { importer: IMPORTER })
  .tap((app) => {
    app.booting(async () => {
      await import('#start/env')
    })
    /*
     * Live-update streams never end on their own, and the HTTP server's
     * terminating hook waits for every open response, so they are closed before
     * `terminate()`. Doing it here, not in a hook, works whatever the app's state
     * when the signal arrives: a hook registered at `ready` does not exist yet
     * while the server already listens and the providers are still starting
     * (ADR-0021, T-OPS-027).
     */
    const terminate = async () => {
      try {
        if (app.container.hasBinding('transmit')) {
          const transmit = await app.container.make('transmit')
          transmit.closeAllStreams()
        }
      } finally {
        await app.terminate()
      }
    }
    app.listen('SIGTERM', terminate)
    app.listenIf(app.managedByPm2, 'SIGINT', terminate)
  })
  .httpServer()
  .start()
  .catch((error) => {
    process.exitCode = 1
    prettyPrintError(error)
  })
