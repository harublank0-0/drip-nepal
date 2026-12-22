-- T-PERF-001: what must hold after the seed and after the load, one row per rule with the number
-- of rows that break it. The first two are the queries of docs/05 §5.10 (`stock_drift`).
WITH mv AS (
  SELECT variant_id, SUM(on_hand_delta) AS on_hand_sum, SUM(reserved_delta) AS reserved_sum
    FROM inventory_movements
   GROUP BY variant_id
), rs AS (
  SELECT variant_id, SUM(quantity) AS open_reserved
    FROM inventory_reservations
   WHERE status IN ('held', 'committed')
   GROUP BY variant_id
)
SELECT 'stock_drift: the journal and the open reservations add up to the stock' AS rule,
       count(*)::int AS broken
  FROM inventory_items i
  LEFT JOIN mv ON mv.variant_id = i.variant_id
  LEFT JOIN rs ON rs.variant_id = i.variant_id
 WHERE i.on_hand  <> COALESCE(mv.on_hand_sum, 0)
    OR i.reserved <> COALESCE(mv.reserved_sum, 0)
    OR i.reserved <> COALESCE(rs.open_reserved, 0)
UNION ALL
SELECT 'stock_drift: every open reservation belongs to an order that still waits for its units',
       count(*)::int
  FROM inventory_reservations r
  JOIN order_items oi ON oi.id = r.order_item_id
  JOIN shop_orders so ON so.id = oi.shop_order_id
  LEFT JOIN shipments s ON s.shop_order_id = so.id AND s.status <> 'cancelled'
 WHERE r.status IN ('held', 'committed')
   AND (so.status IN ('cancelled', 'rejected', 'completed')
        OR s.status NOT IN ('pending', 'packed', 'booking_requested', 'booked',
                            'booking_failed', 'needs_reconciliation')
        OR r.quantity > oi.quantity - oi.rejected_quantity - oi.cancelled_quantity)
UNION ALL
SELECT 'oversell: stock is never below zero, nor reserved above what is on hand', count(*)::int
  FROM inventory_items
 WHERE on_hand < 0 OR reserved < 0 OR reserved > on_hand
UNION ALL
SELECT 'no order without items', count(*)::int
  FROM orders o
 WHERE NOT EXISTS (SELECT FROM order_items oi WHERE oi.order_id = o.id)
UNION ALL
SELECT 'every order has the same units in its items and its reservations', count(*)::int
  FROM order_items oi
  LEFT JOIN (
    SELECT order_item_id, SUM(quantity) AS units FROM inventory_reservations GROUP BY order_item_id
  ) AS kept ON kept.order_item_id = oi.id
 WHERE oi.quantity <> COALESCE(kept.units, 0)
UNION ALL
SELECT 'a chat''s last times are those of its messages', count(*)::int
  FROM conversations c
  JOIN (
    SELECT conversation_id,
           max(created_at) FILTER (WHERE kind = 'message') AS last_at,
           max(created_at) FILTER (WHERE kind = 'message' AND author_side = 'customer') AS customer_at,
           max(created_at) FILTER (WHERE kind = 'message' AND author_side = 'shop') AS shop_at
      FROM conversation_messages
     GROUP BY conversation_id
  ) AS said ON said.conversation_id = c.id
 WHERE c.last_message_at <> said.last_at
    OR c.last_customer_message_at <> said.customer_at
    OR c.last_shop_message_at IS DISTINCT FROM said.shop_at;
