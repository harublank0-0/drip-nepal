/*
 * The rules of the order texts (01 FR-NOT-004; docs/05 §8.14). All [Assumption].
 */

export const ORDER_PLACED_TEXT_TEMPLATE = 'order.placed.sms'

// An older order is not texted: turning the switch on must never text old orders from a replay.
export const ORDER_TEXT_MAX_AGE_HOURS = 2

// Texts to one number in 24 hours, so that orders under somebody else's number cannot flood it.
export const ORDER_TEXTS_PER_NUMBER = 3

export const orderTooOldToText = (placedAt: Date) =>
  Date.now() - placedAt.getTime() > ORDER_TEXT_MAX_AGE_HOURS * 3_600_000
