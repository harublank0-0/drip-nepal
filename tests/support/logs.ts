import { Writable } from 'node:stream'
import { Logger } from '@adonisjs/core/logger'
import loggerConfig from '#config/logger'

/*
 * Log capture for tests that assert what was logged (an alert, a request ID)
 * or that a value was never logged.
 */

export type LogLine = {
  level: string
  fields: Record<string, unknown>
  message: string
  request_id: unknown
}

/*
 * Every line written through an Adonis Logger while `run` runs. `run` is given the
 * lines as they are written, for a test that waits for one (a line written when a
 * response closes, after the client has seen it end).
 */
export async function captureLogs(run: (lines: readonly LogLine[]) => Promise<void>) {
  const lines: LogLine[] = []
  const original = Logger.prototype.log
  Logger.prototype.log = function (this: Logger, level, fields, message, ...values) {
    lines.push({
      level,
      fields: (fields ?? {}) as Record<string, unknown>,
      message: String(message),
      request_id: (this.bindings() as Record<string, unknown>).request_id,
    })
    return original.call(this, level, fields, message, ...values)
  } as Logger['log']
  try {
    await run(lines)
  } finally {
    Logger.prototype.log = original
  }
  return lines
}

/*
 * What the application's logger writes for `lines`, as one text: its own configuration
 * (config/logger.ts), with the redaction of docs/09 §7.2, applied to the fields `captureLogs`
 * caught. The caught fields are what the code logged, before the logger removed what it must not
 * write (a PostgreSQL error's `detail`, which quotes the row), so a test that asks whether a
 * value reached a log line asks this and not the fields. Call it after `captureLogs` has returned,
 * which has put the logger back.
 */
export function writtenAs(lines: readonly LogLine[]) {
  const chunks: string[] = []
  const destination = new Writable({
    write(chunk, _encoding, done) {
      chunks.push(String(chunk))
      done()
    },
  })
  const { app } = loggerConfig.loggers
  const logger = new Logger({
    ...app,
    enabled: true,
    level: 'trace',
    transport: undefined,
    destination,
  })
  for (const line of lines) {
    logger.log(line.level as Parameters<Logger['log']>[0], line.fields, line.message)
  }
  return chunks.join('')
}
