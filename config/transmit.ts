import { defineConfig } from '@adonisjs/transmit'

/*
 * Live updates over Server-Sent Events (ADR-0021 (proposed), 01 FR-SHOP-015).
 * - `pingInterval`: a ping to every open stream each 30 seconds. Cloudflare
 *   closes a proxied connection that sends nothing for 100 seconds, so a
 *   quiet chat would drop its stream; the generated value, `false`, sends no
 *   ping at all. Clients refetch after a reconnect, so nothing is lost
 *   either way (VX-19).
 * - `transport`: none. One web process holds every stream and there is no
 *   Redis (docs/03 D1), so a broadcast reaches the streams of its own process
 *   and no other. A second web container needs a transport first (ADR-0021).
 */
export default defineConfig({
  pingInterval: '30s',
  transport: null,
})
