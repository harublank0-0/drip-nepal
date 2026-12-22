-- T-PERF-001: a copied order has as many rows as the order the app made, in every table of
-- `public` with an `order_id`, a `shop_order_id` or a `shipment_id` (see check_products.sql).
DO $$
DECLARE
  item record;
  counts text;
  wrong bigint;
BEGIN
  FOR item IN
    SELECT c.oid::regclass AS name,
           bool_or(a.attname = 'order_id') AS by_order,
           bool_or(a.attname = 'shop_order_id') AS by_shop_order
      FROM pg_class c
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
     WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
       AND a.attname IN ('order_id', 'shop_order_id', 'shipment_id')
     GROUP BY c.oid
  LOOP
    counts := CASE
      WHEN item.by_order
        THEN format('SELECT order_id, count(*) AS n FROM %s GROUP BY 1', item.name)
      WHEN item.by_shop_order
        THEN format('SELECT so.order_id, count(*) AS n FROM %s t
                       JOIN shop_orders so ON so.id = t.shop_order_id GROUP BY 1', item.name)
      ELSE format('SELECT so.order_id, count(*) AS n FROM %s t
                     JOIN shipments parcel ON parcel.id = t.shipment_id
                     JOIN shop_orders so ON so.id = parcel.shop_order_id GROUP BY 1', item.name)
      END;
    EXECUTE format(
      'WITH counts AS (%s)
       SELECT count(*) FROM load_seed.order_clones c
         LEFT JOIN counts root ON root.order_id = c.root_id
         LEFT JOIN counts copy ON copy.order_id = load_seed.new_id(c.root_id, c.n)
        WHERE COALESCE(root.n, 0) <> COALESCE(copy.n, 0)', counts) INTO wrong;
    IF wrong > 0 THEN
      RAISE EXCEPTION 'T-PERF-001 seed: % copied orders have another number of rows in % than the order the app made', wrong, item.name;
    END IF;
  END LOOP;
END $$;
