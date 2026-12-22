-- T-PERF-001: the 300 accounts that can sign in with the run's password: the customers, and the
-- members who answer the shops' chats (`order_fulfiller`, a role with `shop.messages.reply`,
-- docs/07 §4). They share one scrypt hash, so the seed does not spend a minute on hashing; a
-- sign-in checks it like any other.

INSERT INTO users (email, email_verified_at, password_hash, full_name, age_confirmed_at, status)
SELECT 'load-customer-' || number || '@example.com', now(), params.password_hash,
       'Load customer ' || number, now(), 'active'
  FROM load_seed.params params
  CROSS JOIN LATERAL generate_series(1, params.customers) AS number;

INSERT INTO users (email, email_verified_at, password_hash, full_name, age_confirmed_at, status)
SELECT 'load-member-' || number || '@example.com', now(), params.password_hash,
       'Load member ' || number, now(), 'active'
  FROM load_seed.params params
  CROSS JOIN LATERAL generate_series(1, (SELECT sum(members)::int FROM load_seed.shops)) AS number;

INSERT INTO shop_memberships (shop_id, user_id, role)
SELECT seat.shop_id, member.id, 'order_fulfiller'
  FROM (
    SELECT shop.shop_id, row_number() OVER (ORDER BY shop.slug, place) AS number
      FROM load_seed.shops shop
      CROSS JOIN LATERAL generate_series(1, shop.members) AS place
  ) AS seat
  JOIN users member ON member.email = ('load-member-' || seat.number || '@example.com')::citext;
