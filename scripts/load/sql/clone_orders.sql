-- T-PERF-001: the past orders, 20,000 with the ones the app made (docs/11 §13.1): each shop's
-- completed order, copied over other variants of the shop and spread over the past year. A copy
-- keeps the amounts and the sealed address of its original; only the title and the SKU on its line
-- are the variant's own. `idempotency_keys` and `audit_logs` rows are not copied, no page reads them.

CREATE TABLE load_seed.picks AS
SELECT v.shop_id, v.id AS variant_id, v.product_id, v.sku, p.title,
       row_number() OVER (PARTITION BY v.shop_id ORDER BY v.id) AS place,
       count(*) OVER (PARTITION BY v.shop_id) AS choices
  FROM product_variants v
  JOIN products p ON p.id = v.product_id
 WHERE v.status = 'active'
   AND p.id NOT IN (SELECT root_id FROM load_seed.roots WHERE kind = 'popular');
CREATE UNIQUE INDEX ON load_seed.picks (shop_id, place);
ANALYZE load_seed.picks;

CREATE TABLE load_seed.order_clones AS
SELECT row_number() OVER (ORDER BY copies.copy, shop.slug)::int AS n,
       root.root_id, pick.variant_id, pick.product_id, pick.sku, pick.title,
       interval '11 days' + (copies.copy::float8 / shop.orders) * interval '350 days' AS shift
  FROM load_seed.shops shop
  JOIN load_seed.roots root ON root.kind = 'order' AND root.shop_id = shop.shop_id
  CROSS JOIN LATERAL generate_series(1, shop.orders - 1) AS copies (copy)
  JOIN load_seed.picks pick
    ON pick.shop_id = shop.shop_id AND pick.place = 1 + (copies.copy::bigint * 7919) % pick.choices;
ANALYZE load_seed.order_clones;

-- What the movements of an order point at.
CREATE TABLE load_seed.order_refs AS
SELECT r.order_id, 'inventory_reservation' AS kind, r.id::text AS id
  FROM inventory_reservations r
 WHERE r.order_id IN (SELECT root_id FROM load_seed.roots WHERE kind = 'order')
UNION ALL
SELECT so.order_id, 'shipment', s.id::text
  FROM shipments s
  JOIN shop_orders so ON so.id = s.shop_order_id
 WHERE so.order_id IN (SELECT root_id FROM load_seed.roots WHERE kind = 'order');

SELECT load_seed.clone_rows('orders',
  'load_seed.order_clones c JOIN orders s ON s.id = c.root_id',
  '{id}',
  jsonb_build_object(
    'number', '''DN-'' || load_seed.code(c.n, 7)',
    'idempotency_key_id', 'NULL',
    'contact_phone_hash',
      'sha256(convert_to(''load-test-phone-'' || (c.n % 15000), ''UTF8''))'));

SELECT load_seed.clone_rows('shop_orders',
  'load_seed.order_clones c JOIN shop_orders s ON s.order_id = c.root_id',
  '{id,order_id}',
  jsonb_build_object(
    'number', '''DN-'' || load_seed.code(c.n, 7) || ''-1''',
    'completed_at', 's.created_at + interval ''10 days'' - c.shift'));

SELECT load_seed.clone_rows('order_items',
  'load_seed.order_clones c JOIN order_items s ON s.order_id = c.root_id',
  '{id,order_id,shop_order_id}',
  jsonb_build_object(
    'variant_id', 'c.variant_id',
    'product_id', 'c.product_id',
    'product_title_snapshot', 'c.title',
    'sku_snapshot', 'c.sku'));

SELECT load_seed.clone_rows('order_events',
  'load_seed.order_clones c JOIN order_events s ON s.order_id = c.root_id',
  '{id,order_id,shop_order_id}');

SELECT load_seed.clone_rows('inventory_reservations',
  'load_seed.order_clones c JOIN inventory_reservations s ON s.order_id = c.root_id',
  '{id,order_id,order_item_id}',
  jsonb_build_object('variant_id', 'c.variant_id'));

SELECT load_seed.clone_rows('shipments',
  'load_seed.order_clones c
     JOIN shop_orders so ON so.order_id = c.root_id
     JOIN shipments s ON s.shop_order_id = so.id',
  '{id,shop_order_id}',
  jsonb_build_object(
    'shipped_at', 's.created_at + interval ''1 day'' - c.shift',
    'delivered_at', 's.created_at + interval ''3 days'' - c.shift',
    'return_window_ends_at', 's.created_at + interval ''10 days'' - c.shift'));

SELECT load_seed.clone_rows('shipment_items',
  'load_seed.order_clones c
     JOIN shop_orders so ON so.order_id = c.root_id
     JOIN shipment_items s ON s.shop_order_id = so.id',
  '{shipment_id,order_item_id,shop_order_id}');

SELECT load_seed.clone_rows('shipment_events',
  'load_seed.order_clones c
     JOIN shop_orders so ON so.order_id = c.root_id
     JOIN shipments parcel ON parcel.shop_order_id = so.id
     JOIN shipment_events s ON s.shipment_id = parcel.id',
  '{id,shipment_id}');

SELECT load_seed.clone_rows('payments',
  'load_seed.order_clones c JOIN payments s ON s.order_id = c.root_id',
  '{id,order_id,shop_order_id}');

SELECT load_seed.clone_rows('payment_allocations',
  'load_seed.order_clones c JOIN payment_allocations s ON s.order_id = c.root_id',
  '{payment_id,order_id,shop_order_id}');

SELECT load_seed.clone_rows('inventory_movements',
  'load_seed.order_clones c
     JOIN load_seed.order_refs r ON r.order_id = c.root_id
     JOIN inventory_movements s ON s.reference_type = r.kind AND s.reference_id = r.id',
  '{id}',
  jsonb_build_object(
    'variant_id', 'c.variant_id',
    'reference_id', 'load_seed.new_id(s.reference_id::uuid, c.n)::text'));

-- The units the copies sold were received first, so the journal still adds up to the stock on
-- hand (docs/05 §5.10): one receipt per variant, as `adjustInventory` writes it.
INSERT INTO inventory_movements (shop_id, variant_id, kind, on_hand_delta, reserved_delta,
  reason_code, note, actor_user_id, reference_type, reference_id, created_at)
SELECT shop.shop_id, c.variant_id, 'adjustment', sum(line.quantity), 0,
       'received_stock', 'Stock of the past orders', shop.owner_id, 'request',
       gen_random_uuid()::text, now() - interval '400 days'
  FROM load_seed.order_clones c
  JOIN order_items line ON line.order_id = c.root_id
  JOIN load_seed.shops shop ON shop.shop_id = line.shop_id
 GROUP BY shop.shop_id, shop.owner_id, c.variant_id;
