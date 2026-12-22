-- T-PERF-001: 40,000 chats of six rows each, 240,000 messages: the card of a product and five
-- texts in turn. Every customer account has one chat with each shop; the others are guests', each
-- of a browser of its own. The last messages are spread over 300 days, inside the year a chat is
-- kept (docs/04a §15.1 `chat_retention_months`), and one chat in ten waits for the shop's answer.
-- The times follow `appendMessage`: a message moves its side's own read mark (docs/04a §14.4).

CREATE TABLE load_seed.chats AS
SELECT shop.shop_id, shop.owner_id, customer.id AS user_id,
       row_number() OVER (ORDER BY shop.slug, copies.copy) AS n,
       copies.copy % 10 = 0 AS waits,
       pick.product_id,
       now() - times.age AS started_at,
       uuidv7(-times.age) AS id,
       uuidv7(-times.age) AS visitor_id
  FROM load_seed.shops shop
  CROSS JOIN load_seed.params params
  CROSS JOIN LATERAL generate_series(1, shop.chats) AS copies (copy)
  CROSS JOIN LATERAL (
    SELECT interval '1 hour'
           + (((copies.copy::bigint * 7919) % shop.chats)::float8 / shop.chats) * interval '300 days'
           AS age
  ) AS times
  JOIN load_seed.picks pick
    ON pick.shop_id = shop.shop_id AND pick.place = 1 + (copies.copy::bigint * 104729) % pick.choices
  LEFT JOIN users customer
    ON copies.copy <= params.customers
   AND customer.email = ('load-customer-' || copies.copy || '@example.com')::citext;
CREATE UNIQUE INDEX ON load_seed.chats (id);
ANALYZE load_seed.chats;

INSERT INTO chat_visitors (id, token_hash, created_at, last_seen_at)
SELECT visitor_id, sha256(convert_to('load-test-visitor-' || n, 'UTF8')), started_at, started_at
  FROM load_seed.chats
 WHERE user_id IS NULL;

INSERT INTO conversations (id, shop_id, customer_user_id, started_visitor_id, guest_name,
  guest_email, guest_age_confirmed_at, guest_notice_version, started_from,
  last_message_at, last_customer_message_at, last_shop_message_at,
  customer_read_at, shop_read_at, created_at, updated_at)
SELECT c.id, c.shop_id, c.user_id,
       CASE WHEN c.user_id IS NULL THEN c.visitor_id END,
       CASE WHEN c.user_id IS NULL THEN 'Load guest ' || c.n END,
       CASE WHEN c.user_id IS NULL THEN 'load-past-guest-' || c.n || '@example.com' END,
       CASE WHEN c.user_id IS NULL THEN c.started_at END,
       CASE WHEN c.user_id IS NULL THEN params.notice_version END,
       'product',
       c.started_at + interval '15 minutes',
       c.started_at + CASE WHEN c.waits THEN interval '15 minutes' ELSE interval '9 minutes' END,
       c.started_at + CASE WHEN c.waits THEN interval '12 minutes' ELSE interval '15 minutes' END,
       c.started_at + interval '15 minutes',
       c.started_at + CASE WHEN c.waits THEN interval '12 minutes' ELSE interval '15 minutes' END,
       c.started_at, c.started_at + interval '15 minutes'
  FROM load_seed.chats c
  CROSS JOIN load_seed.params params;

INSERT INTO conversation_messages (id, conversation_id, shop_id, author_side, author_user_id, kind,
  body, product_id, client_message_id, created_at)
SELECT uuidv7(line.at - now()), c.id, c.shop_id, line.side,
       CASE line.side WHEN 'shop' THEN c.owner_id ELSE c.user_id END,
       CASE line.place WHEN 0 THEN 'item' ELSE 'message' END,
       line.body,
       CASE line.place WHEN 0 THEN c.product_id END,
       CASE line.place WHEN 0 THEN NULL ELSE gen_random_uuid() END,
       line.at
  FROM load_seed.chats c
  CROSS JOIN LATERAL (
    SELECT place,
           c.started_at + place * interval '3 minutes' AS at,
           CASE WHEN place IN (0, 1, 3) OR (place = 5 AND c.waits) THEN 'customer' ELSE 'shop' END
             AS side,
           (ARRAY[
             NULL,
             'Namaste, please tell me if this fits a little loose. I usually wear a medium.',
             'Namaste, it is a regular fit. Take the large if you like it loose.',
             'Thank you. I live near Patan Dhoka, please say how long the delivery takes.',
             'One to two days inside the valley. You pay when it arrives.',
             'All right, thank you.'
           ])[place + 1] AS body
      FROM generate_series(0, 5) AS place
  ) AS line
 ORDER BY line.at;
