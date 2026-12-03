/*
 * The shape of an order number (docs/04a §11.1 `orders.number`; 05 §4.3 `placeOrder`):
 * `DN-` and seven characters of Crockford's base 32, which has no I, L, O or U,
 * so a number read aloud or copied from an email has few look-alikes. One rule
 * for the routes' matchers (`/checkout/complete/{orderNumber}`,
 * `/track/{orderNumber}`), the order lookup's validator (`lookupOrder`, R1-S
 * part 5a) and the lookup form, so none of them can disagree about what a
 * number is.
 */
export const ORDER_NUMBER_PATTERN = /^DN-[0-9A-HJKMNP-TV-Z]{7}$/

/*
 * A number as a buyer types it: trimmed and upper-cased, because the numbers
 * are upper-case and a reader copying from an email or a parcel slip may type
 * either case. It does not check the shape.
 */
export const normalizeOrderNumber = (value: string) => value.trim().toUpperCase()
