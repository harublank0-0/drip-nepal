// A variant to name, and one value of its options as the database answers it, in axis order.
export type LabelledVariant = { id: string; is_default: boolean }
export type VariantOptionLabel = { variant_id: string; name: string; label: string }

/*
 * The label of each variant: "Size: M / Colour: Black" in the order of `options`, or "Default" for
 * the default variant. The options are grouped once, so a shop's whole catalogue (a year's sales
 * report names every size that sold) costs one pass, not one for each variant.
 */
export function labelVariants(
  variants: readonly LabelledVariant[],
  options: readonly VariantOptionLabel[]
): Map<string, string> {
  const own = Map.groupBy(options, (option) => option.variant_id)
  return new Map(
    variants.map((variant) => [
      variant.id,
      variant.is_default
        ? 'Default'
        : (own.get(variant.id) ?? []).map(({ name, label }) => `${name}: ${label}`).join(' / '),
    ])
  )
}
