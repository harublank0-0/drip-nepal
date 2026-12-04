import type { ShopOrderOutcome } from '#modules/orders/queries'

/*
 * What `acceptShopOrder`, `rejectShopOrder` and `recordPhoneConfirmation` answer
 * (docs/06 §13.5; openapi.yaml `ShopOrderOutcome`; R1-S parts 6b-i and 6b-ii): the shop
 * order's number and its order's, its status, when it was accepted or rejected, the
 * rejection's reason code, the COD payment's method and status, the live shipment's
 * status, and the order's verification (status, method, time; never the staff notes). Each member is listed,
 * so nothing follows into a response by accident. The answer is stored with the
 * idempotency key and replayed (06 §7.5), so it holds nothing personal: no recipient,
 * no note, no email and no ID. The seller's order page reads `getShopOrder` again
 * after a write for everything else. Times are RFC 3339 UTC.
 */
export function shopOrderOutcomeJson(outcome: ShopOrderOutcome) {
  return {
    number: outcome.number,
    order_number: outcome.orderNumber,
    status: outcome.status,
    accepted_at: outcome.acceptedAt?.toISOString() ?? null,
    rejected_at: outcome.rejectedAt?.toISOString() ?? null,
    rejection_reason: outcome.rejectionReason,
    payment: { method: outcome.payment.method, status: outcome.payment.status },
    shipment_status: outcome.shipmentStatus,
    verification: {
      status: outcome.verification.status,
      method: outcome.verification.method,
      verified_at: outcome.verification.verifiedAt?.toISOString() ?? null,
    },
  }
}
