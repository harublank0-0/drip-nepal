import { toMinor, type Minor } from '#modules/platform/money'

export type { Minor } from '#modules/platform/money'

/*
 * The rounding rules of docs/04 §18.2 (ADR-0007). Every division of money has one of them, on
 * magnitudes: a sign is applied after rounding (rule 3). `allocate` (rule 4) joins with the first
 * discount, R2. Rule 5 has one SQL form, in the shop's sales figures (T-ORD-117), and checkout still
 * writes rule 2 itself for the commission (`commissionMinor`).
 */

// round(a × b / c), half up; a ≥ 0, b ≥ 0, c > 0. BigInt inside, so a × b cannot lose precision.
export function mulDivHalfUp(a: Minor, b: number, c: number): Minor {
  const [A, B, C] = [BigInt(a), BigInt(b), BigInt(c)]
  if (A < 0n || B < 0n || C <= 0n) throw new RangeError(`no rounding for ${a} × ${b} / ${c}`)
  return toMinor((2n * A * B + C) / (2n * C))
}

/*
 * The amount of the first `units` units of an order line, `A(c)` of docs/05 §3.2: cumulative, so
 * what is taken off a line in several steps always adds up to the line exactly. The units taken off
 * last are `amountOfUnits(line, after) - amountOfUnits(line, before)`.
 */
export function amountOfUnits(
  line: { lineTotalMinor: Minor; quantity: number },
  units: number
): Minor {
  if (units < 0 || units > line.quantity) {
    throw new RangeError(`${units} of ${line.quantity} units`)
  }
  return mulDivHalfUp(line.lineTotalMinor, units, line.quantity)
}
