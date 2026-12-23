/*
 * `notification_deliveries.status` (docs/04a §14.3): the values of
 * `notification_deliveries_status_check`, in its order. T-ARCH-011 fails if
 * the two differ (docs/04 §2.4). `sending` is a text handed to the provider
 * whose result is not recorded yet; an email is never in it.
 */
export const NOTIFICATION_STATUSES = ['queued', 'sending', 'sent', 'failed'] as const
export type NotificationStatus = (typeof NOTIFICATION_STATUSES)[number]
