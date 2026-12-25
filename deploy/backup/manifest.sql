-- The exact row counts of the tables that only ever grow (docs/11 §11.2), taken just before the
-- dump, so a restored database holds at least as many rows of each.
\set ON_ERROR_STOP on
SELECT 'orders', count(*) FROM public.orders
UNION ALL SELECT 'shop_orders', count(*) FROM public.shop_orders
UNION ALL SELECT 'order_items', count(*) FROM public.order_items
UNION ALL SELECT 'payments', count(*) FROM public.payments
UNION ALL SELECT 'refunds', count(*) FROM public.refunds
UNION ALL SELECT 'ledger_entries', count(*) FROM public.ledger_entries
UNION ALL SELECT 'inventory_movements', count(*) FROM public.inventory_movements
UNION ALL SELECT 'audit_logs', count(*) FROM public.audit_logs;
