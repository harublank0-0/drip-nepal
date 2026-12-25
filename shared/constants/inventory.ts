/*
 * The reasons a vendor chooses for a stock `adjustment` (docs/05 §5.2,
 * 04a §8.3 `inventory_movements_reason_code_check`): shared so the server's
 * validator and the stock page offer one list (R1-S part 2f-iv-a). The
 * inventory module re-exports it beside the rest of the column's values,
 * which T-ARCH-011 compares with the constraint.
 */
export const VENDOR_ADJUSTMENT_REASONS = [
  'received_stock',
  'damaged',
  'lost',
  'found',
  'sold_offline',
  'data_entry_error',
] as const
export type VendorAdjustmentReason = (typeof VENDOR_ADJUSTMENT_REASONS)[number]

/*
 * A size on sale with at most as many units left as the shop chose is running low (01
 * AC-FR-INV-004-1; `shops.low_stock_threshold`, 2 until it chooses). At most this many: the CHECK of
 * 04a §6.1.
 */
export const LOW_STOCK_MOST = 1000

// The stock page says what each size sold in as many days, today included (docs/08 §2.5 `/inventory`).
export const SOLD_LATELY_DAYS = 30
