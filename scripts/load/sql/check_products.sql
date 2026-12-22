-- T-PERF-001: a copied product must be what the app would have left. For every table of `public`
-- with a `product_id` or a `variant_id`, the copy has as many rows as the product it was copied
-- from, so a table that a later change adds fails the seed until clone_products.sql copies it.
-- The listings, which the app itself wrote for both, say the same but for what names the product.
DO $$
DECLARE
  item record;
  counts text;
  wrong bigint;
  named text[] := ARRAY['product_id', 'public_id', 'slug', 'title', 'published_at', 'refreshed_at',
                        'search_tsv'];
BEGIN
  FOR item IN
    SELECT c.oid::regclass AS name, bool_or(a.attname = 'product_id') AS by_product
      FROM pg_class c
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
     WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
       AND a.attname IN ('product_id', 'variant_id')
     GROUP BY c.oid
  LOOP
    counts := CASE WHEN item.by_product
      THEN format('SELECT product_id, count(*) AS n FROM %s GROUP BY 1', item.name)
      ELSE format('SELECT v.product_id, count(*) AS n FROM %s t
                     JOIN product_variants v ON v.id = t.variant_id GROUP BY 1', item.name)
      END;
    EXECUTE format(
      'WITH counts AS (%s)
       SELECT count(*) FROM load_seed.product_clones c
         LEFT JOIN counts root ON root.product_id = c.root_id
         LEFT JOIN counts copy ON copy.product_id = c.product_id
        WHERE COALESCE(root.n, 0) <> COALESCE(copy.n, 0)', counts) INTO wrong;
    IF wrong > 0 THEN
      RAISE EXCEPTION 'T-PERF-001 seed: % copied products have another number of rows in % than the product the app made', wrong, item.name;
    END IF;
  END LOOP;

  SELECT count(*) INTO wrong
    FROM load_seed.product_clones c
    LEFT JOIN product_listings root ON root.product_id = c.root_id
    LEFT JOIN product_listings copy ON copy.product_id = c.product_id
   WHERE copy.product_id IS NULL
      OR to_jsonb(root) - named IS DISTINCT FROM to_jsonb(copy) - named;
  IF wrong > 0 THEN
    RAISE EXCEPTION 'T-PERF-001 seed: % copied products have another listing than the product the app made', wrong;
  END IF;

  SELECT count(*) INTO wrong
    FROM load_seed.shops shop
   WHERE shop.products <> (SELECT count(*) FROM products p
                            WHERE p.shop_id = shop.shop_id AND p.status = 'published');
  IF wrong > 0 THEN
    RAISE EXCEPTION 'T-PERF-001 seed: % shops do not have their number of published products', wrong;
  END IF;
END $$;
