-- T-PERF-001: copies the products the app made until each shop has its number (A-03, docs/11
-- §13.1). `rebuildListings` of the app writes the copies' listings afterwards.

CREATE TABLE load_seed.product_clones (
  n int PRIMARY KEY,
  root_id uuid NOT NULL,
  product_id uuid NOT NULL,
  shift interval NOT NULL
);

INSERT INTO load_seed.product_clones (n, root_id, product_id, shift)
SELECT made.n, made.root_id, load_seed.new_id(made.root_id, made.n), made.n * interval '90 minutes'
  FROM (
    SELECT row_number() OVER (ORDER BY copies.copy, shop.slug)::int AS n, root.root_id
      FROM load_seed.shops shop
      CROSS JOIN LATERAL (
        SELECT count(*)::int AS made FROM products p WHERE p.shop_id = shop.shop_id
      ) AS has
      CROSS JOIN LATERAL (
        SELECT count(*)::int AS roots FROM load_seed.roots r
         WHERE r.kind = 'product' AND r.shop_id = shop.shop_id
      ) AS from_roots
      CROSS JOIN LATERAL generate_series(1, shop.products - has.made) AS copies (copy)
      JOIN load_seed.roots root
        ON root.kind = 'product' AND root.shop_id = shop.shop_id
       AND root.place = 1 + copies.copy % from_roots.roots
  ) AS made;
CREATE UNIQUE INDEX ON load_seed.product_clones (product_id);
ANALYZE load_seed.product_clones;

SELECT load_seed.clone_rows('products',
  'load_seed.product_clones c JOIN products s ON s.id = c.root_id',
  '{id}',
  jsonb_build_object(
    'public_id', 'load_seed.code(c.n, 8)',
    'slug', 's.slug || ''-'' || c.n',
    'title', 's.title || '' '' || c.n'));

SELECT load_seed.clone_rows('product_attribute_values',
  'load_seed.product_clones c JOIN product_attribute_values s ON s.product_id = c.root_id',
  '{product_id}');

SELECT load_seed.clone_rows('product_option_axes',
  'load_seed.product_clones c JOIN product_option_axes s ON s.product_id = c.root_id',
  '{product_id}');

SELECT load_seed.clone_rows('product_variants',
  'load_seed.product_clones c JOIN product_variants s ON s.product_id = c.root_id',
  '{id,product_id}',
  jsonb_build_object('sku', 's.sku || ''-'' || c.n'));

SELECT load_seed.clone_rows('variant_option_values',
  'load_seed.product_clones c JOIN variant_option_values s ON s.product_id = c.root_id',
  '{variant_id,product_id}');

SELECT load_seed.clone_rows('inventory_items',
  'load_seed.product_clones c
     JOIN product_variants v ON v.product_id = c.root_id
     JOIN inventory_items s ON s.variant_id = v.id',
  '{variant_id}');

SELECT load_seed.clone_rows('inventory_movements',
  'load_seed.product_clones c
     JOIN product_variants v ON v.product_id = c.root_id
     JOIN inventory_movements s ON s.variant_id = v.id',
  '{id,variant_id}',
  jsonb_build_object('reference_id', 'load_seed.new_id(s.reference_id::uuid, c.n)::text'));

SELECT load_seed.clone_rows('media_assets',
  'load_seed.product_clones c
     JOIN product_media m ON m.product_id = c.root_id
     JOIN media_assets s ON s.id = m.media_asset_id',
  '{id}',
  jsonb_build_object('original_key',
    '''originals/'' || s.shop_id || ''/'' || load_seed.new_id(s.id, c.n) || ''/v1'''));

SELECT load_seed.clone_rows('product_media',
  'load_seed.product_clones c JOIN product_media s ON s.product_id = c.root_id',
  '{product_id,media_asset_id}');

ANALYZE products, product_attribute_values, product_option_axes, product_variants,
  variant_option_values, inventory_items, inventory_movements, media_assets, product_media;
