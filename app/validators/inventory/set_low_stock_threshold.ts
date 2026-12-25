import vine from '@vinejs/vine'
import { LOW_STOCK_MOST } from '#shared/constants/inventory'

// `setLowStockThreshold` (proposed, docs/06 §13.8; 01 AC-FR-INV-004-1): a JSON number of whole units.
export const LOW_STOCK_THRESHOLD_MEMBERS = ['units'] as const

export const setLowStockThresholdValidator = vine.create({
  units: vine.number({ strict: true }).withoutDecimals().range([0, LOW_STOCK_MOST]),
})
