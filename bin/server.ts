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
     * the app terminates (ADR-0021, T-OPS-027). Two nets share `closeLiveStreams`
     * of the stream registry, which marks the process as draining (a stream
     * requested from then on answers an empty 503, T-OPS-028) and closes every
     * stream:
     * - the signal handler covers a SIGTERM at any moment, start-up included, when
     *   the `ready` hook below does not exist yet while the server already
     *   listens and the providers are still starting;
     * - the `ready` hook covers every other `terminate()` after start-up, such as
     *   core's own call when the HTTP server emits `error`. It is registered after
     *   the HTTP server's terminating hook, so it runs before that hook's
     *   `server.close()`.
     * Both do nothing until the app has booted and the `transmit` binding exists:
     * the registry imports the Transmit service, which needs the binding and, as
     * its first act, waits for the app's `booted` hook, so an import made while
     * the providers are still booting would hold a SIGTERM back until they were
     * done. No stream can exist then: the HTTP server listens only after the boot.
     * That is why the registry is imported here, when it is needed, and not at the
     * top of the file. A second close is harmless.
     */
    const closeLiveStreams = async () => {
      if (app.isBooted && app.container.hasBinding('transmit')) {
        const registry = await import('#modules/platform/live_streams')
        registry.closeLiveStreams()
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
