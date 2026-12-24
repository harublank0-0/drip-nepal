import vine from '@vinejs/vine'

/*
 * `updateStorefront` (proposed, docs/06 §13.8; 01 FR-SHOP-016): whether the shop's
 * own storefront is published, and whether the marketplace lists it. Each may be left
 * out, which keeps it, and takes a JSON boolean only.
 */
export const STOREFRONT_MEMBERS = ['published', 'marketplace_listed'] as const

export const updateStorefrontValidator = vine.create({
  published: vine.boolean({ strict: true }).optional(),
  marketplace_listed: vine.boolean({ strict: true }).optional(),
})
