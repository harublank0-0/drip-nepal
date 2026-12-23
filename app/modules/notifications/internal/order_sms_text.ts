import { appUrl } from '#config/app'
import { formatNPR } from '#shared/format/money'

/*
 * The words of the order texts (01 FR-NOT-004). One text costs one message
 * only while it has at most 160 characters, all of the GSM-7 basic set, so
 * the no-break space of `formatNPR` becomes a plain one. The link is the
 * same for a guest and an account, `/track/<number>`, never signed or
 * shortened. Nothing a person typed is in them, so no courier, tracking
 * number or shop name (T-NOT-010).
 */
const NO_BREAK_SPACE = String.fromCharCode(0xa0)

const cash = (amountMinor: number) => formatNPR(amountMinor).replaceAll(NO_BREAK_SPACE, ' ')

const trackLink = (number: string, origin: string) => new URL(`/track/${number}`, origin).toString()

export function orderPlacedText(
  order: { number: string; grandTotalMinor: number },
  origin: string = appUrl
) {
  return `DripNepal: we got your order ${order.number}. Pay ${cash(order.grandTotalMinor)} in cash on delivery. Track it: ${trackLink(order.number, origin)}`
}

// "Your parcel": an order of two shops has two, each with its own text.
export function parcelShippedText(
  parcel: { number: string; codDueMinor: number | null },
  origin: string = appUrl
) {
  const ready =
    parcel.codDueMinor === null ? '' : ` Keep ${cash(parcel.codDueMinor)} ready in cash.`
  return `DripNepal: your parcel is on its way (order ${parcel.number}).${ready} Track it: ${trackLink(parcel.number, origin)}`
}

export function deliveryFailedText(parcel: { number: string }, origin: string = appUrl) {
  return `DripNepal: the courier could not deliver your parcel (order ${parcel.number}). To arrange another try, open ${trackLink(parcel.number, origin)}`
}
