import env from '#start/env'

/*
 * The uptime monitor outside the host (docs/11 §7.2, §9.1). `heartbeatUrl` is the address that the
 * worker pings; whoever knows it can report a worker that is not there, so it is kept as a secret.
 */
export const monitoringConfig = {
  heartbeatUrl: env.get('HEARTBEAT_URL') ?? null,
}
