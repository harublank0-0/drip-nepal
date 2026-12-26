import { expireAbandoned } from '#modules/cart/jobs/expire_abandoned'
import { rebuildListings } from '#modules/catalog/jobs/rebuild_listings'
import { generateSitemap } from '#modules/catalog/jobs/generate_sitemap'
import { refreshListing } from '#modules/catalog/jobs/refresh_listing'
import { revokeSessions } from '#modules/identity/jobs/revoke_sessions'
import { verifyAccount } from '#modules/logistics/jobs/verify_account'
import { syncBranches } from '#modules/logistics/jobs/sync_branches'
import { cleanupAbandoned } from '#modules/media/jobs/cleanup_abandoned'
import { processUpload } from '#modules/media/jobs/process_upload'
import { checkMessageWaiting } from '#modules/messaging/jobs/message_waiting'
import { purgeExpiredChats } from '#modules/messaging/jobs/purge_expired'
import { dispatchNotification } from '#modules/notifications/jobs/dispatch'
import { sendEmail } from '#modules/notifications/jobs/send_email'
import { sendSms } from '#modules/notifications/jobs/send_sms'
import { bookCourierShipmentJob } from '#modules/orders/jobs/book_courier_shipment'
import { requestCourierCancellationJob } from '#modules/orders/jobs/request_courier_cancellation'
import {
  pollCourierComments,
  syncCourierCommentsJob,
} from '#modules/orders/jobs/sync_courier_comments'
import { processCourierEventJob } from '#modules/orders/jobs/process_courier_event'
import {
  pollCourierStatuses,
  sweepCourierBookings,
  sweepCourierEvents,
} from '#modules/orders/jobs/courier_schedules'
import { autoComplete } from '#modules/orders/jobs/auto_complete'
import { sendCodOutcomeReminder } from '#modules/orders/jobs/cod_outcome_reminder'
import type { JobEnvelope, JobPayloads, QueueName } from '#modules/platform/jobs'
import { heartbeat } from '#modules/platform/jobs/heartbeat'
import { purgeIdempotencyKeys } from '#modules/platform/jobs/purge_idempotency_keys'

/*
 * The handlers `node ace jobs:work` registers, and the schedules it starts
 * (docs/03 §9; times in Asia/Kathmandu). A queue of `JOB_QUEUES` without a
 * handler here would wait for its milestone; today every one has one. Each
 * handler gets the payload and the attempt it holds, so a job can tell its
 * last retry.
 */

export type JobAttempt = { retryCount: number; retryLimit: number; requestId: string | null }

type Handler<Q extends QueueName> = (
  payload: JobPayloads[Q] & JobEnvelope,
  attempt: JobAttempt
) => Promise<unknown>

export const JOB_HANDLERS: { [Q in QueueName]?: Handler<Q> } = {
  // M1 part 1b: the token emails (docs/03 §9, docs/04a §14.3).
  'notifications.dispatch': (payload) => dispatchNotification(payload),
  'notifications.send_email': (payload) => sendEmail(payload),
  // The "order placed" text (docs/03 §9, docs/05 §8.14).
  'notifications.send_sms': (payload) => sendSms(payload),
  // M1 part 4: sessions that no longer hold the user's stamp (docs/03 §9, docs/07 §3.3).
  'identity.revoke_sessions': (payload) => revokeSessions(payload),
  // R1-S part 2a: the listing read model (docs/04a §7.12).
  'catalog.refresh_listing': (payload) => refreshListing(payload),
  // R1-S part 2e-i: the nightly full recompute (docs/03 §9, ADR-0014).
  'catalog.rebuild_listings': (_payload, attempt) => rebuildListings(attempt.requestId),
  'catalog.refresh_shop_listings': (payload, attempt) =>
    rebuildListings(attempt.requestId, payload.shop_id),
  'catalog.generate_sitemap': async (_payload, attempt) => {
    await generateSitemap(attempt.requestId)
  },
  // R1-S part 2d-ii: the image worker and the daily cleanup (ADR-0013 decisions 3 and 6).
  'media.process_upload': (payload) => processUpload(payload),
  'media.cleanup_abandoned': (_payload, attempt) => cleanupAbandoned(attempt.requestId),
  // R1-S part 4b: the daily expiry of carts nobody has touched (docs/03 §9, docs/04a §10.1).
  'cart.expire_abandoned': (_payload, attempt) => expireAbandoned(attempt.requestId),
  'logistics.verify_account': (payload) => verifyAccount(payload),
  'logistics.sync_branches': (payload) => syncBranches(payload),
  'orders.book_courier_shipment': (payload, attempt) => bookCourierShipmentJob(payload, attempt),
  'orders.request_courier_cancellation': (payload, attempt) =>
    requestCourierCancellationJob(payload, attempt),
  'orders.process_courier_event': (payload, attempt) => processCourierEventJob(payload, attempt),
  // Vendor workspace part V4b: the comments between a shop and its courier (05 §6.3).
  'orders.sync_courier_comments': (payload, attempt) => syncCourierCommentsJob(payload, attempt),
  'orders.poll_courier_comments': (_payload, attempt) => pollCourierComments(attempt.requestId),
  'orders.poll_courier_statuses': (_payload, attempt) => pollCourierStatuses(attempt),
  'orders.sweep_courier_bookings': (_payload, attempt) => sweepCourierBookings(attempt.requestId),
  'orders.sweep_courier_events': (_payload, attempt) => sweepCourierEvents(attempt.requestId),
  // R1-S part 6e-i: the completion after the return window (05 §6.1).
  'orders.auto_complete': (_payload, attempt) => autoComplete(attempt.requestId),
  // R1-S part 6e-ii: the shop's reminder of a COD outcome still open (05 §8.9).
  'orders.cod_outcome_reminder': (payload, attempt) =>
    sendCodOutcomeReminder(payload.shop_order_id, attempt.requestId),
  // Chat part C4: the check, 10 minutes after a message, that decides whether an email goes.
  'messaging.message_waiting': (payload, attempt) =>
    checkMessageWaiting(payload.conversation_id, payload.side, attempt.requestId),
  // Chat part C6: the nightly deletion of old chats (docs/03 §9, docs/04a §14.4).
  'messaging.purge_expired': (_payload, attempt) => purgeExpiredChats(attempt.requestId),
  // The answers no request can replay any more (docs/06 §7.6).
  'platform.purge_idempotency_keys': (_payload, attempt) => purgeIdempotencyKeys(attempt.requestId),
  // "The worker is alive", to a monitor outside (docs/11 §7.2).
  'platform.heartbeat': () => heartbeat(),
}

export const JOB_SCHEDULES: { queue: QueueName; cron: string; data: object }[] = [
  // Every 5 minutes (docs/03 §9, 11 §7.2).
  { queue: 'platform.heartbeat', cron: '*/5 * * * *', data: {} },
  { queue: 'orders.poll_courier_statuses', cron: '*/30 * * * *', data: {} },
  { queue: 'orders.poll_courier_comments', cron: '*/10 * * * *', data: {} },
  { queue: 'orders.sweep_courier_bookings', cron: '*/5 * * * *', data: {} },
  { queue: 'orders.sweep_courier_events', cron: '*/15 * * * *', data: {} },
  // Hourly at :05 (docs/03 §9, 05 §9.4, 11 §8.4).
  { queue: 'platform.purge_idempotency_keys', cron: '5 * * * *', data: {} },
  // Hourly at :15 (docs/03 §9, 05 §9.4, 11 §8.4).
  { queue: 'orders.auto_complete', cron: '15 * * * *', data: {} },
  // Daily at 02:00 (docs/03 §9, docs/04a §10.1).
  { queue: 'cart.expire_abandoned', cron: '0 2 * * *', data: {} },
  // Daily at 02:15 (docs/03 §9, docs/04a §14.4), before the photo clean-up of 02:45.
  { queue: 'messaging.purge_expired', cron: '15 2 * * *', data: {} },
  // Daily at 02:30 (docs/04a §9.12).
  { queue: 'logistics.sync_branches', cron: '30 2 * * *', data: { provider_code: 'ncm' } },
  // Daily at 02:45 (docs/03 §9, ADR-0013 decision 6).
  { queue: 'media.cleanup_abandoned', cron: '45 2 * * *', data: {} },
  // After the 03:30 `catalog.rebuild_listings`, so the sitemap lists the rebuilt rows (11 §8.4).
  { queue: 'catalog.generate_sitemap', cron: '0 4 * * *', data: {} },
  // Daily at 03:30 (docs/03 §9, ADR-0014).
  { queue: 'catalog.rebuild_listings', cron: '30 3 * * *', data: {} },
]

/*
 * How many jobs of a queue the worker runs at once; 2 unless listed. Images
 * one at a time (docs/11 §13.2, 03 §7.5): one decode in memory at a time.
 */
export const DEFAULT_JOB_CONCURRENCY = 2
export const JOB_CONCURRENCY: { [Q in QueueName]?: number } = {
  'media.process_upload': 1,
}

/*
 * How many jobs one worker of a queue takes together; 1 unless listed. pg-boss waits out its
 * two-second poll after each job it took alone, so a queue would get through about one job a
 * second. These are the queues that orders, products and messages fill many at a time: a full take
 * is followed by the next one at once (app/modules/platform/job_worker.ts). With 2 workers that is
 * at most 4 jobs of a queue at the same moment, the worker's pool (docs/03 §3.4, §9).
 */
export const JOBS_TOGETHER: { [Q in QueueName]?: number } = {
  'notifications.dispatch': 2,
  'notifications.send_email': 2,
  'notifications.send_sms': 2,
  'catalog.refresh_listing': 2,
  'messaging.message_waiting': 2,
}
