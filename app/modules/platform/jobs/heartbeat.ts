import logger from '@adonisjs/core/services/logger'
import {
  heartbeatMonitor,
  type HeartbeatMonitor,
} from '#modules/platform/providers/heartbeat_monitor'

/*
 * `platform.heartbeat` (docs/03 §9, docs/11 §7.2), every 5 minutes: tells the uptime monitor that the
 * worker works. The ping goes from the schedule through pg-boss to this handler, so a worker that died,
 * a scheduler that hangs and a database out of reach all stop it, and the monitor raises `worker_down`
 * (11 §9.7). A ping that fails is a warning and no more: the monitor misses it by itself.
 */
export async function heartbeat(monitor: Pick<HeartbeatMonitor, 'ping'> = heartbeatMonitor()) {
  const result = await monitor.ping()
  if (result.outcome === 'failed') {
    logger.warn({ event: 'platform.heartbeat_failed', reason: result.reason }, 'heartbeat not sent')
  }
  return result.outcome
}
