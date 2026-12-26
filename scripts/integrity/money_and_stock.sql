-- T-PAY-012: what must hold between the rows of orders, payments and stock, whatever happened to them,
-- one row per rule with the number of rows that break it. The table's CHECKs keep each row right by
-- itself; these compare rows with each other. It only reads, and it changes and repairs nothing: a
-- broken rule is looked into by a person (docs/11 §10.22). A repair is never automatic.
--
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f scripts/integrity/money_and_stock.sql
--
-- `dripnepal.shop_ids`, when set in the session, is a list of shop IDs with commas: only the orders and
-- the stock of those shops are read (the tests, which share a database).
WITH scope AS MATERIALIZED (
  SELECT id AS shop_id
    FROM shops
   WHERE COALESCE(current_setting('dripnepal.shop_ids', true), '') = ''
      OR id = ANY (string_to_array(current_setting('dripnepal.shop_ids', true), ',')::uuid[])
), so AS MATERIALIZED (
  SELECT so.* FROM shop_orders so JOIN scope ON scope.shop_id = so.shop_id
), items AS MATERIALIZED (
  SELECT oi.*, oi.quantity - oi.rejected_quantity - oi.cancelled_quantity AS kept
    FROM order_items oi JOIN scope ON scope.shop_id = oi.shop_id
), of_shop_order AS (
  SELECT shop_order_id,
         SUM(line_subtotal_minor) AS subtotal, SUM(discount_minor) AS discount,
         SUM(commission_minor) AS commission,
         -- A(k) of docs/05 §4.7: what the rejected units cost, rounded half up once per line.
         SUM((2 * line_total_minor * rejected_quantity + quantity) / (2 * quantity)) AS rejected
    FROM items
   GROUP BY shop_order_id
), cod AS MATERIALIZED (
  SELECT p.* FROM payments p JOIN so ON so.id = p.shop_order_id WHERE p.method = 'cod'
), parcel AS MATERIALIZED (
  SELECT s.* FROM shipments s JOIN so ON so.id = s.shop_order_id WHERE s.status <> 'cancelled'
), mv AS (
  SELECT m.variant_id, SUM(m.on_hand_delta) AS on_hand, SUM(m.reserved_delta) AS reserved
    FROM inventory_movements m JOIN scope ON scope.shop_id = m.shop_id
   GROUP BY m.variant_id
), rs AS (
  SELECT r.variant_id, SUM(r.quantity) AS reserved
    FROM inventory_reservations r JOIN scope ON scope.shop_id = r.shop_id
   WHERE r.status IN ('held', 'committed')
   GROUP BY r.variant_id
), units AS (
  SELECT r.order_item_id,
         COALESCE(SUM(r.quantity) FILTER (WHERE r.status IN ('held', 'committed')), 0) AS open,
         COALESCE(SUM(r.quantity) FILTER (WHERE r.status = 'consumed'), 0) AS consumed
    FROM inventory_reservations r JOIN scope ON scope.shop_id = r.shop_id
   GROUP BY r.order_item_id
)
SELECT 'money: an order is the sum of its shop orders' AS rule, count(*)::int AS broken
  FROM orders o
  JOIN LATERAL (
    SELECT SUM(x.items_subtotal_minor) AS subtotal, SUM(x.shipping_fee_minor) AS shipping,
           SUM(x.discount_minor) AS discount, SUM(x.total_minor) AS total
      FROM shop_orders x WHERE x.order_id = o.id
  ) AS s ON true
 WHERE o.id IN (SELECT order_id FROM so)
   AND (o.items_subtotal_minor, o.shipping_total_minor, o.discount_total_minor, o.grand_total_minor)
       IS DISTINCT FROM (s.subtotal, s.shipping, s.discount, s.total)
UNION ALL
SELECT 'money: a shop order is the sum of its lines, its commission too', count(*)::int
  FROM so
  LEFT JOIN of_shop_order AS l ON l.shop_order_id = so.id
 WHERE (so.items_subtotal_minor, so.discount_minor, so.commission_total_minor)
       IS DISTINCT FROM (l.subtotal, l.discount, l.commission)
UNION ALL
SELECT 'money: a cash-on-delivery shop order has one payment', count(*)::int
  FROM so
  JOIN orders o ON o.id = so.order_id AND o.payment_method = 'cod'
  LEFT JOIN (SELECT shop_order_id, count(*) AS n FROM cod GROUP BY shop_order_id) AS c
    ON c.shop_order_id = so.id
 WHERE c.n IS DISTINCT FROM 1
UNION ALL
SELECT 'money: the cash to pay is the total less the units the shop could not supply', count(*)::int
  FROM cod
  JOIN so ON so.id = cod.shop_order_id AND so.status <> 'rejected'
  JOIN of_shop_order AS l ON l.shop_order_id = so.id
 WHERE cod.amount_minor <> so.total_minor - l.rejected
UNION ALL
SELECT 'money: a payment is allocated to its shop order in full, and so is the cash it took', count(*)::int
  FROM cod
  LEFT JOIN (
    SELECT payment_id, SUM(amount_minor) AS amount, SUM(captured_minor) AS captured,
           bool_and(shop_order_id = (SELECT p.shop_order_id FROM payments p WHERE p.id = payment_id)) AS own
      FROM payment_allocations GROUP BY payment_id
  ) AS a ON a.payment_id = cod.id
 WHERE a.payment_id IS NULL OR NOT a.own
    OR a.amount <> cod.amount_minor OR a.captured <> cod.captured_minor
UNION ALL
SELECT 'money: no cash is due or taken on an order that ended, and none is given up on one that goes on',
       count(*)::int
  FROM cod
  JOIN so ON so.id = cod.shop_order_id
 WHERE CASE so.status
         WHEN 'awaiting_acceptance' THEN cod.status <> 'awaiting_collection'
         WHEN 'accepted' THEN cod.status = 'cancelled'
         WHEN 'completed' THEN cod.status <> 'collected'
         WHEN 'cancelled' THEN cod.status NOT IN ('cancelled', 'not_collected')
         WHEN 'rejected' THEN cod.status <> 'cancelled'
         ELSE false
       END
UNION ALL
SELECT 'money: cash is taken only for a parcel that left the shop and did not come back', count(*)::int
  FROM cod
  LEFT JOIN parcel ON parcel.shop_order_id = cod.shop_order_id
 WHERE cod.status = 'collected'
   AND COALESCE(parcel.status, 'none') NOT IN ('shipped', 'out_for_delivery', 'delivered')
UNION ALL
SELECT 'money: the courier was told to collect what the customer owes', count(*)::int
  FROM parcel
  JOIN cod ON cod.shop_order_id = parcel.shop_order_id
 WHERE parcel.logistics_account_id IS NOT NULL AND parcel.cod_amount_minor <> cod.amount_minor
UNION ALL
SELECT 'stock: the journal and the open reservations add up to the stock (05 §5.10)', count(*)::int
  FROM inventory_items i
  JOIN scope ON scope.shop_id = i.shop_id
  LEFT JOIN mv ON mv.variant_id = i.variant_id
  LEFT JOIN rs ON rs.variant_id = i.variant_id
 WHERE i.on_hand <> COALESCE(mv.on_hand, 0)
    OR i.reserved <> COALESCE(mv.reserved, 0)
    OR i.reserved <> COALESCE(rs.reserved, 0)
UNION ALL
SELECT 'stock: never below zero, nor reserved above what is on hand', count(*)::int
  FROM inventory_items i
  JOIN scope ON scope.shop_id = i.shop_id
 WHERE i.on_hand < 0 OR i.reserved < 0 OR i.reserved > i.on_hand
UNION ALL
SELECT 'stock: a line holds the units it still needs until they ship, and none once its order ended (05 §5.10)',
       count(*)::int
  FROM items
  JOIN so ON so.id = items.shop_order_id
  LEFT JOIN parcel ON parcel.shop_order_id = so.id
  LEFT JOIN units ON units.order_item_id = items.id
 WHERE CASE
         WHEN so.status IN ('cancelled', 'rejected') THEN COALESCE(units.open, 0) <> 0
         WHEN so.status = 'completed' OR parcel.shipped_at IS NOT NULL
           THEN COALESCE(units.open, 0) <> 0 OR COALESCE(units.consumed, 0) <> items.kept
         ELSE COALESCE(units.open, 0) <> items.kept OR COALESCE(units.consumed, 0) <> 0
       END
UNION ALL
SELECT 'stock: a parcel carries every unit its order still needs, and no more', count(*)::int
  FROM items
  JOIN so ON so.id = items.shop_order_id AND so.status IN ('accepted', 'completed')
  JOIN parcel ON parcel.shop_order_id = so.id AND parcel.shipped_at IS NOT NULL
  LEFT JOIN shipment_items si ON si.shipment_id = parcel.id AND si.order_item_id = items.id
 WHERE COALESCE(si.quantity, 0) <> items.kept;
