import env from '#start/env'

/*
 * The keys of docs/07 §5.5, typed for the code that uses them (docs/09
 * §6.3): application code imports this file, never #start/env. Each value is
 * a `Secret` that prints redacted; callers `.release()` it at the point of use.
 */
export const fieldEncryption = {
  keys: env.get('DATA_ENCRYPTION_KEYS'),
  activeKeyId: env.get('DATA_ENCRYPTION_ACTIVE_KEY_ID'),
}

export const blindIndexKey = env.get('BLIND_INDEX_KEY')

export const hmacKeys = {
  limiter: env.get('HMAC_KEY_LIMITER'),
  auditIp: env.get('HMAC_KEY_AUDIT_IP'),
  notifyAddress: env.get('HMAC_KEY_NOTIFY_ADDRESS'),
  // Signs the tracking link of a guest's order email (orders/domain/order_link.ts; R1-S part 5b).
  orderLink: env.get('HMAC_KEY_ORDER_LINK'),
  // Keys `chat_email_codes.code_hash`, the 6-digit email codes of chat (messaging/domain/chat_code.ts; chat part C3).
  chatCode: env.get('HMAC_KEY_CHAT_CODE'),
  // Signs the links in chat's reply emails, the open link and the stop link (messaging/domain/chat_link.ts; chat part C4).
  chatLink: env.get('HMAC_KEY_CHAT_LINK'),
  // Unset until the error tracker is (docs/09 §5.6).
  telemetry: env.get('HMAC_KEY_TELEMETRY'),
}
