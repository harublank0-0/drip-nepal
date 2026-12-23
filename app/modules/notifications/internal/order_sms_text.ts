import { appUrl } from '#config/app'
import { formatNPR } from '#shared/format/money'

/*
 * The words of the "order placed" text (01 FR-NOT-004). One text costs one
 * message only while it has at most 160 characters, all of the GSM-7 basic
 * set, so the no-break space of `formatNPR` becomes a plain one. The link is
 * the same for a guest and an account, `/track/<number>`, never signed or
 * shortened. Nothing a person typed is in it (T-NOT-010).
 */
const NO_BREAK_SPACE = String.fromCharCode(0xa0)

export function orderPlacedText(
  order: { number: string; grandTotalMinor: number },
  origin: string = appUrl
) {
  const amount = formatNPR(order.grandTotalMinor).replaceAll(NO_BREAK_SPACE, ' ')
  const link = new URL(`/track/${order.number}`, origin).toString()
  return `DripNepal: we got your order ${order.number}. Pay ${amount} in cash on delivery. Track it: ${link}`
}
