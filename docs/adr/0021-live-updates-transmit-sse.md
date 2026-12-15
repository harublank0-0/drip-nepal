# ADR-0021: Live updates with Transmit over Server-Sent Events

Status: Draft v1 (2026-12-15)

## Status

- **Decision status:** Accepted
- **Date:** 2026-12-15
- **Deciders:** product owner (chat, FR-SHOP-015, and the choice of Transmit over polling or a hosted service, 2026-12-15) and lead developer
- **Supersedes / superseded by:** — / —. Adds one exception to [ADR-0004](0004-inertia-reads-json-api-writes.md) decisions 2 and 6 (decision 5 below), recorded there in a dated note.
- **Related open items:** VX-19 (the stream through Cloudflare and Caddy, checked at go-live)

## Context

Customers, guests among them, chat with a shop on DripNepal ([01 FR-SHOP-015](../01-product-requirements.md#fr-shop-015-customershop-chat), proposed; [risks §2.3](../risks-and-open-decisions.md#23-decision-log)). A message must reach the other side while both are online (AC-FR-SHOP-015-4). Until now the server had no way to tell an open page that something changed: pages read through Inertia props and refresh when the user acts or a poll asks ([ADR-0004](0004-inertia-reads-json-api-writes.md)).

The constraints:

- **One web process and no Redis.** One Droplet runs one `web` container, one `worker` and Caddy. Redis is ruled out in R1 ([03 §1.2](../03-system-architecture.md#12-constraints) D1, [11 §1.2](../11-deployment-and-operations.md#12-the-recommended-stack)). Live push must work inside the web process.
- **Cloudflare Free in front.** Cloudflare closes a proxied connection that sends nothing for 100 seconds, and Caddy must pass a stream on as it is written [Verify-external VX-19].
- **No third-party scripts on the storefront** in R1 ([08 §10.1](../08-ui-ux-and-design-system.md#101-budgets)), and every processor of personal data goes on the [07 §5.8](../07-security-threat-model-and-permissions.md#58-analytics-and-third-party-processors) register.
- **Shop scoping and privacy.** An out-of-scope shop ID answers like a missing one (`T-SEC-001`), and a shop never sees a customer's email ([07 §5.2](../07-security-threat-model-and-permissions.md#52-vendor-visibility-of-customer-contact-data)).

`@adonisjs/transmit` is AdonisJS's package for Server-Sent Events. Version 3.0.3 runs on `@boringnode/transmit` 0.4.x, which keeps the open streams and their channels in the memory of the process; a shared transport (Redis or MQTT) is optional [Verified-repo: the npm registry and the installed 3.0.3 and 0.4.4, 2026-12-15]. Three behaviours of the library shaped the decision [Verified-repo `@boringnode/transmit` 0.4.4 `build/src/stream_manager.js`, `@adonisjs/transmit` 3.0.3 `build/src/controllers/`]:

- it subscribes a channel that matches no authorisation rule: its `verifyAccess` answers true when it finds none;
- it reads `uid` and `channel` unchecked, so a missing `uid` or a `channel` that is not text throws and answers 500;
- an exception inside a rule gets the same 400 as a refusal, and nothing is logged.

## Decision

1. **Transmit over Server-Sent Events, inside the web process.** `@adonisjs/transmit` 3.0.3 (core `@boringnode/transmit` 0.4.x), with `transport: null` and a ping to every open stream each 30 seconds (`config/transmit.ts`). A broadcast reaches the streams of the process that sends it.
2. **Signals carry IDs only.** A signal is a plain object of 1 to 8 members, and every key and every value matches `^[A-Za-z0-9_-]{1,64}$` (`assertLiveSignal` in `app/modules/platform/live.ts`). Anything else throws `InvariantViolation`, whose message quotes neither key nor value. A page that hears a signal fetches what changed through the authorised JSON API, so a stream never carries message text.
3. **A signal is sent only after the outer transaction commits.** `broadcastAfterCommit(trx, channel, signal)` registers the broadcast as the transaction's `after('commit')` hook, so a rolled-back write sends nothing, as [ADR-0010](0010-postgres-jobs-pg-boss-transactional-send.md) does for jobs. It refuses a savepoint client of `withSavepoint` (`isSavepoint`): Lucid runs a savepoint's commit hooks when the savepoint is released, before the outer commit and even if the outer transaction later rolls back. The hook never throws, since Lucid drops a hook's error and skips the hooks after it: a broadcast that fails logs one `live.broadcast_failed` line at `error`, with the error's class and never the channel or the payload, and the transaction's later signals still go out.
4. **One rule table authorises channels, and refuses by default.** `start/live.ts` holds the table: a channel pattern and the rule that decides who may follow it. It registers each rule with Transmit, and the subscribe route asks `knownLiveChannel` first: a channel that is not exactly an instance of a pattern in the table is refused before Transmit sees it. A rule uses the same queries as the API. The shop inbox, `chat/shops/{shopId}`, uses `shopInboxFollowable`: `shop.messages.reply` (proposed) and the shop's status ([07 §4.5](../07-security-threat-model-and-permissions.md#45-operation--permission-condensed), [§4.8](../07-security-threat-model-and-permissions.md#48-how-policies-are-implemented)). Two patterns that could match one channel stop the boot (`assertLiveChannelPatternsDisjoint`). An exception inside a rule logs one `live.authorise_failed` line at `error`, with the pattern, the error class and the SQLSTATE and never the channel, a user ID or a message, and the subscribe is refused.
5. **The library's three routes, outside `/api/v1`.** Transmit fixes them: `GET /__transmit/events` (the stream), `POST /__transmit/subscribe` and `POST /__transmit/unsubscribe`. The two `POST` routes are an exception to ADR-0004's "every write through `/api/v1`", because they change no business data, only which channels an open stream hears.
   - They pass the whole router stack: the session, Shield's CSRF check through the `X-XSRF-TOKEN` header the client sends, silent auth and the account-status guard.
   - They are named `live.events`, `live.subscribe` and `live.unsubscribe` (`LIVE_ROUTE_NAMES`), and they are charged `live_ip` per client network ([06 §9.1](../06-api-design.md#91-rate-limits)). A library route with another pattern stops the boot, so no route runs unnamed and unlimited.
   - A malformed request (a `uid` that is not text of 1 to 64 characters, or a `channel` that is not text of 1 to 128 [Assumption]) and every refusal get the same empty 400. Other errors answer problem details: the exception handler treats `/__transmit/` like `/api/` ([09 §5.4](../09-code-structure-and-engineering-standards.md#54-the-exception-handler)).
   - They never refresh `seller_seen_at` ([07 §3.4](../07-security-threat-model-and-permissions.md#34-idle-and-absolute-timeouts-per-surface)).
   - [06 §2.5](../06-api-design.md#25-live-update-routes-adr-0021) specifies their inputs and answers.
6. **Streams close first at shutdown, and clients catch up.** `app.terminate()` runs the `terminating` hooks before it shuts the providers down. The HTTP server's hook waits for Node's `server.close()`, which waits for every open response; an event stream never ends by itself, and Transmit's provider closes the streams only in its `shutdown()`. Left alone, the stop would wait for Docker's SIGKILL 30 seconds later, past the 20 seconds Caddy holds a request during a deploy ([11 §7.3](../11-deployment-and-operations.md#73-sigterm-handling)) [Verified-repo `@adonisjs/application` 9.1.1 `terminate()`, `@adonisjs/core` 7.7.0 HTTP server]. So `bin/server.ts` closes every live stream first with one function, `closeLiveStreams()` (`closeAllStreams()` when the `transmit` binding exists), through two nets:
   - the SIGTERM handler, which pm2's SIGINT shares, closes the streams and then calls `app.terminate()`. It works at any moment, start-up included, when no hook added at `ready` exists yet while the HTTP server already answers and the providers are still starting;
   - a `terminating` hook added at `ready`, after the HTTP server's own and so run before its `server.close()`, covers every other `terminate()` after start-up, such as the one `@adonisjs/core` calls when the HTTP server emits `error`. Without it, a server crash with streams open would leave the process hanging instead of exiting with code 1.

   A second `closeAllStreams()` changes nothing (`T-OPS-027`, proposed). The page's client, which chat part C2 builds, reconnects to the new container and refetches what it shows, so nothing is lost: the database is the record, and a signal is only a nudge.

## Alternatives considered

- **Polling.** The open chat asks the API every few seconds. Nothing new to install, but a reply arrives seconds late, and every open chat sends requests while nothing happens: phone data for the customer and load on the server that grows with visitors.
- **A hosted chat service** (TalkJS, Stream, Pusher). Its script would run on the storefront, which 08 §10.1 bans; it would be a new processor holding every message (07 §5.8); and it is priced per user.

## Consequences

**Positive**

- No new stateful service, no third-party script and no new processor. The streams reuse the session, the CSRF check, the limiter and the queries the API authorises with.

**Negative**

- One more kind of long-lived connection to watch. Each open stream holds a socket and some memory in the web process. `live_ip` bounds how often streams are opened and channels subscribed, not how many stay open ([07 TM-24](../07-security-threat-model-and-permissions.md#tm-24-resource-exhaustion-and-expensive-queries)). Chat part C2 builds a cap on the streams one client network holds open, with a maximum stream age, and a count of the open streams in a log line or a health detail ([12 §9](../12-roadmap-and-backlog.md#9-single-seller-launch-r1-s), C2 items (a) and (b)). The routes answer from chat part C1 on, even while `chat_enabled` (proposed) is off, though nothing is published on them; C2 decides whether they refuse while it is off (item (d)).
- A channel is authorised once, at subscribe. A member who is removed, signs out or goes idle keeps an open stream, and its channels, until the page reconnects; the maximum stream age that chat part C2 builds bounds how long. This is acceptable because a signal holds IDs only and every read of content is checked again by the API ([07 §4.8](../07-security-threat-model-and-permissions.md#48-how-policies-are-implemented)).
- A stream's `uid` is a bearer for that stream. A subscribe is checked against the caller's own session and adds the channel to whichever open stream has that `uid`. The page's client (chat part C2) draws the `uid` at random, and it is never logged: the access log records the route pattern, not the query. The library keys a stream's channels by `uid` alone, so a second stream opened with a `uid` already held takes over that `uid`'s later subscribes, which answer 400 once the older stream closes ([07 §4.8](../07-security-threat-model-and-permissions.md#48-how-policies-are-implemented)). Chat part C2 binds each `uid` to its opener and refuses a stream for a `uid` already held (12 §9, C2 item (c)).
- A broadcast made in the worker reaches nobody, since the worker holds no stream. A job that must push a live signal needs a transport first.
- A second web process needs a transport before it runs: Redis, or a small one on PostgreSQL `LISTEN/NOTIFY` ([03 §13](../03-system-architecture.md#13-evolution-path-without-a-rewrite)).
- A deploy ends every open stream at once: each open page reconnects to the new container and refetches what it shows, and each reconnect is charged to `live_ip` like any other.
- The library's `EventStreamController` has no guard for a stream that was destroyed as it opened. A reconnect that reaches the draining process after `closeAllStreams()` makes its `response.stream()` throw, and one 500 `http.error` is logged. It is noise, since the client reconnects to the new process; chat part C2 answers such a request 503 while the process drains ([12 §9](../12-roadmap-and-backlog.md#9-single-seller-launch-r1-s), C2).

## When to revisit

- A second web container is needed ([03 §13](../03-system-architecture.md#13-evolution-path-without-a-rewrite)).
- A job must push a live signal.
- VX-19 fails at go-live: Cloudflare or Caddy holds the stream back, or cuts it despite the ping.

## Verification

- `T-SHOP-011`: who may follow a shop's inbox, by role and shop status, and over HTTP: a member receives a signal, and an idle seller, a guest, a stranger, another shop's owner, an unknown shop, the shop's ID in upper case and the channel with an extra slash each get the same empty 400 while holding an open stream; a rule that throws logs `live.authorise_failed` and refuses.
- `T-SHOP-012`: a signal is broadcast once, after the commit, and never after a rollback; a broadcast that throws logs `live.broadcast_failed` without the channel or the payload, and the next signal is still sent; a key or value that could carry text, and a savepoint client, are refused.
- `T-SHOP-013`: the stream's headers; CSRF and the `live_ip` limit as problem details; malformed requests and a channel with no rule answer 400; the library's routes are exactly three, each named and limited; the channel matcher never accepts a channel Transmit would not tie to the pattern, and overlapping patterns are refused; the ping is every 30 seconds; a stream refused during shutdown still logs its access line, with the client IP read when the request started.
- VX-19, at go-live ([12 §9](../12-roadmap-and-backlog.md#9-single-seller-launch-r1-s) part 7): a stream held open for more than 100 seconds through Cloudflare and Caddy on the production host, receiving a signal at once, before `chat_enabled` (proposed) is turned on.
- `T-OPS-027` (proposed): the real web process, sent SIGTERM once it has fully started and with a stream open, ends the stream and exits with code 0 within 5 seconds ([11 §7.3](../11-deployment-and-operations.md#73-sigterm-handling)). It fails with neither net. Checked by hand on 2026-12-15: with the handler's own close removed it still passes, so the `ready` net works alone for a `terminate()` after start-up; and a SIGTERM during start-up, with the jobs provider delayed 4 seconds, ends the stream. No test triggers the server-crash path.

## Related

- [01 FR-SHOP-015](../01-product-requirements.md#fr-shop-015-customershop-chat), [12 §9](../12-roadmap-and-backlog.md#9-single-seller-launch-r1-s) (chat part C1)
- [03 §3.3](../03-system-architecture.md#33-inside-the-web-process) (the web process holds the streams), [06 §2.5](../06-api-design.md#25-live-update-routes-adr-0021) and [§9.1](../06-api-design.md#91-rate-limits) (`live_ip`), [07 §4.8](../07-security-threat-model-and-permissions.md#48-how-policies-are-implemented) (channel rules), [11 §4.5](../11-deployment-and-operations.md#45-staging-and-production-compose) (Caddy), [§7.3](../11-deployment-and-operations.md#73-sigterm-handling) (shutdown) and [§10.16](../11-deployment-and-operations.md#1016-live-chat-not-updating) (runbook)
- [risks: VX-19](../risks-and-open-decisions.md#31-register)
- [ADR-0004](0004-inertia-reads-json-api-writes.md), [ADR-0010](0010-postgres-jobs-pg-boss-transactional-send.md), [ADR-0018](0018-error-contract-problem-details.md)
