import { monitoringConfig } from '#config/monitoring'
import { PortAdapter } from '#modules/platform/ports/port_adapter'

/*
 * The ping of the worker's heartbeat (docs/03 §11.1, docs/11 §7.2): one GET of the address that the
 * monitor gave us, which any heartbeat monitor takes. The address is a secret, so an answer names the
 * status or the error's name only, never the URL, which `fetch` puts in its messages.
 */
export type PingOutcome = { outcome: 'off' | 'sent' } | { outcome: 'failed'; reason: string }

const TIMEOUT_MS = 10_000

export class HeartbeatMonitor extends PortAdapter {
  protected readonly adapterName = 'HeartbeatMonitor'

  readonly #url: string | null
  readonly #fetch: typeof fetch

  constructor(url: string | null, options: { fetch?: typeof fetch } = {}) {
    super()
    this.#url = url
    this.#fetch = options.fetch ?? fetch
  }

  async ping(): Promise<PingOutcome> {
    this.guard('ping')
    if (!this.#url) return { outcome: 'off' }
    try {
      const response = await this.#fetch(this.#url, {
        signal: AbortSignal.timeout(TIMEOUT_MS),
        redirect: 'error',
      })
      return response.ok
        ? { outcome: 'sent' }
        : { outcome: 'failed', reason: `http_${response.status}` }
    } catch (error) {
      return { outcome: 'failed', reason: error instanceof Error ? error.name : 'unknown' }
    }
  }
}

export const heartbeatMonitor = () =>
  new HeartbeatMonitor(monitoringConfig.heartbeatUrl?.release() || null)
