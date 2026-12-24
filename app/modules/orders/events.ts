/*
 * The queues the `orders` module hosts for the courier path (docs/03 §9,
 * M6; payloads carry identifiers only). The booking and status jobs live
 * here because they apply shipment transitions; they reach the courier only
 * through `logistics` (docs/09 §2.3 rule 3).
 *
 * - `orders.book_courier_shipment`: sent in the booking transaction.
 * - `orders.request_courier_cancellation`: sent in the transaction that records a
 *   cancellation request for a courier without the `cancellation` capability.
 * - `orders.process_courier_event`: reads a parcel's history and replays it;
 *   sent by the callback receiver, the poll, a staff refresh or resolution,
 *   and the lost-event sweeper. `courier_event_id` is the trigger row, if any.
 * - `orders.sync_courier_comments`: reads the courier's comments on a parcel and posts the
 *   shop's that wait, keyed by the parcel; sent by `addShopOrderComment`, the callback receiver
 *   and `orders.poll_courier_comments`, which is scheduled (05 §6.3; vendor workspace part V4b).
 * - `orders.poll_courier_statuses`, `orders.sweep_courier_bookings`,
 *   `orders.sweep_courier_events`: scheduled.
 * - `orders.auto_complete`: scheduled hourly; completes the shop orders whose return
 *   window has ended (05 §6.1; R1-S part 6e-i).
 * - `orders.cod_outcome_reminder`: sent 24 h ahead by the transactions that leave a COD
 *   outcome open, keyed by the shop order (05 §8.9; R1-S part 6e-ii).
 */
declare module '#modules/platform/jobs' {
  interface JobPayloads {
    'orders.book_courier_shipment': { shipment_id: string; shop_id: string }
    'orders.request_courier_cancellation': { shipment_id: string; shop_id: string }
    'orders.process_courier_event': {
      shipment_id: string
      shop_id: string
      courier_event_id: string | null
    }
    'orders.sync_courier_comments': { shipment_id: string; shop_id: string }
    'orders.poll_courier_comments': Record<string, never>
    'orders.poll_courier_statuses': Record<string, never>
    'orders.sweep_courier_bookings': Record<string, never>
    'orders.sweep_courier_events': Record<string, never>
    'orders.auto_complete': Record<string, never>
    'orders.cod_outcome_reminder': { shop_order_id: string }
  }
}

export {}
