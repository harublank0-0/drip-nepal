import type { CodCollectionResult } from '#modules/orders/actions/record_cod_collection'
import type { FulfillmentOutcome } from '#modules/orders/actions/record_fulfillment_event'

/*
 * What `recordFulfillmentEvent` answers (docs/06 §13.5, §14.6; openapi.yaml
 * `FulfillmentResult`; R1-S part 6d-i): the shop order's number, status and version,
 * the parcel's status, courier and tracking, attempts and times, with the stored end
 * of the return window (04a §11.5), and `next_steps` for the order page
 * (`record_cod_collection` after a delivery whose cash is not recorded yet). Each
 * member is listed, so nothing follows into a response by accident; the answer is
 * stored with the idempotency key and replayed (06 §7.5), so it holds nothing
 * personal. Times are RFC 3339 UTC.
 */
export function fulfillmentResultJson(outcome: FulfillmentOutcome) {
  const { shipment } = outcome
  return {
    shop_order: {
      number: outcome.shopOrder.number,
      status: outcome.shopOrder.status,
      version: outcome.shopOrder.version,
    },
    shipment: {
      status: shipment.status,
      courier_name: shipment.courierName,
      tracking_number: shipment.trackingNumber,
      tracking_url: shipment.trackingUrl,
      attempt_count: shipment.attemptCount,
      shipped_at: shipment.shippedAt?.toISOString() ?? null,
      delivered_at: shipment.deliveredAt?.toISOString() ?? null,
      return_window_ends_at: shipment.returnWindowEndsAt?.toISOString() ?? null,
    },
    next_steps: outcome.nextSteps,
  }
}

/*
 * What `recordCodCollection` answers (docs/06 §13.5; openapi.yaml `CodCollectionResult`;
 * R1-S part 6d-ii): the shop order's number, status and version, the COD payment's
 * method, status, amount due and amount captured, and `next_steps` (`mark_delivered` when
 * the cash is collected while the parcel is still on its way). Nothing personal; the
 * answer is stored with the key.
 */
export function codCollectionResultJson(result: CodCollectionResult) {
  return {
    shop_order: {
      number: result.shopOrder.number,
      status: result.shopOrder.status,
      version: result.shopOrder.version,
    },
    payment: {
      method: result.payment.method,
      status: result.payment.status,
      amount_minor: result.payment.amountMinor,
      captured_minor: result.payment.capturedMinor,
    },
    next_steps: result.nextSteps,
  }
}
