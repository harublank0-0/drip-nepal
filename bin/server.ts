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
     * the app terminates (ADR-0021, T-OPS-027). Two nets share `closeLiveStreams`:
     * - the signal handler covers a SIGTERM at any moment, start-up included, when
     *   the `ready` hook below does not exist yet while the server already
     *   listens and the providers are still starting;
     * - the `ready` hook covers every other `terminate()` after start-up, such as
     *   core's own call when the HTTP server emits `error`. It is registered after
     *   the HTTP server's terminating hook, so it runs before that hook's
     *   `server.close()`.
     * A second `closeAllStreams()` is harmless.
     */
    const closeLiveStreams = async () => {
      if (app.container.hasBinding('transmit')) {
        const transmit = await app.container.make('transmit')
        transmit.closeAllStreams()
      }
    }
    const terminate = async () => {
      try {
        await closeLiveStreams()
      } finally {
        await app.terminate()
      }
    }
    void app.ready(() => {
      app.terminating(closeLiveStreams)
    })
    app.listen('SIGTERM', terminate)
    app.listenIf(app.managedByPm2, 'SIGINT', terminate)
  })
  .httpServer()
  .start()
  .catch((error) => {
    process.exitCode = 1
    prettyPrintError(error)
  })
