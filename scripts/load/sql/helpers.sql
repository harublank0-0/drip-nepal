-- T-PERF-001: the tools of the seed, in a schema of their own that finish.sql drops.
-- The seed makes a few products and orders through the app and copies their rows here, table by
-- table, with new IDs. Constraints and triggers stay on. No file of this folder may contain the
-- character that knex reads as a binding (docs/09 §8.6), not even in a comment.

DROP SCHEMA IF EXISTS load_seed CASCADE;
CREATE SCHEMA load_seed;

-- One row per shop, written by seed_app.spec.ts: how much of everything it gets.
CREATE TABLE load_seed.shops (
  slug text PRIMARY KEY,
  shop_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  products int NOT NULL,
  orders int NOT NULL,
  chats int NOT NULL,
  members int NOT NULL
);

-- What the app made: `product` (copied), `popular` (never copied) and `order` (copied).
CREATE TABLE load_seed.roots (
  kind text NOT NULL,
  shop_id uuid NOT NULL,
  root_id uuid NOT NULL,
  place int NOT NULL,
  PRIMARY KEY (kind, shop_id, place)
);

-- One row: the hash of the run's password, and the version of the privacy notice in force.
CREATE TABLE load_seed.params (
  password_hash text NOT NULL,
  notice_version text NOT NULL,
  customers int NOT NULL
);

-- The ID of copy `n` of a row: the same answer each time, so tables can be copied one by one and
-- still point at each other. It has the shape of a UUIDv7, a minute earlier for each copy.
CREATE FUNCTION load_seed.new_id(old uuid, n int) RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT (
    lpad(to_hex((extract(epoch FROM COALESCE(uuid_extract_timestamp(old),
      timestamptz '2026-01-01 00:00:00+00')) * 1000)::bigint - n::bigint * 60000), 12, '0')
    || '7' || substr(hashed.hex, 1, 3) || '8' || substr(hashed.hex, 4, 15)
  )::uuid
  FROM (SELECT md5(old::text || ':' || n::text) AS hex) AS hashed
$$;

-- `size` characters of the alphabet of public IDs and order numbers (Crockford base32), different
-- for each `n`: an odd multiplier is a bijection modulo a power of two.
CREATE FUNCTION load_seed.code(n int, size int) RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT string_agg(
    substr('0123456789ABCDEFGHJKMNPQRSTVWXYZ',
      (((n::bigint * 654188383517 + 271828182845) >> (5 * (digit - 1))) & 31)::int + 1, 1),
    '' ORDER BY digit)
  FROM generate_series(1, size) AS digit
$$;

-- Copies rows of `target`. `source` is a FROM clause that names the row to copy `s` and the row
-- with its `n` and `shift` `c`. Columns in `remap` get the ID of the copy, a column in `overrides`
-- gets the given SQL expression, a timestamp is moved back by `c.shift`, and any other column is
-- copied as it is, so a column added later is copied too.
CREATE FUNCTION load_seed.clone_rows(
  target regclass, source text, remap text[], overrides jsonb DEFAULT '{}'
) RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE
  names text;
  expressions text;
  unknown text;
  copied bigint;
BEGIN
  SELECT string_agg(asked.name, ', ') INTO unknown
    FROM (SELECT unnest(remap) AS name UNION SELECT jsonb_object_keys(overrides)) AS asked
   WHERE NOT EXISTS (
     SELECT FROM pg_attribute a
      WHERE a.attrelid = target AND a.attname = asked.name AND a.attnum > 0 AND NOT a.attisdropped);
  IF unknown IS NOT NULL THEN
    RAISE EXCEPTION 'T-PERF-001 seed: % has no column %', target, unknown;
  END IF;

  SELECT string_agg(quote_ident(a.attname), ', ' ORDER BY a.attnum),
         string_agg(COALESCE(overrides ->> a.attname::text, CASE
           WHEN a.attname::text = ANY (remap) THEN format('load_seed.new_id(s.%I, c.n)', a.attname)
           WHEN a.atttypid = 'timestamptz'::regtype THEN format('s.%I - c.shift', a.attname)
           ELSE format('s.%I', a.attname) END), ', ' ORDER BY a.attnum)
    INTO names, expressions
    FROM pg_attribute a
   WHERE a.attrelid = target AND a.attnum > 0 AND NOT a.attisdropped
     AND a.attgenerated = '' AND a.attidentity = '';
  EXECUTE format('INSERT INTO %s (%s) SELECT %s FROM %s', target, names, expressions, source);
  GET DIAGNOSTICS copied = ROW_COUNT;
  RETURN copied;
END $$;
