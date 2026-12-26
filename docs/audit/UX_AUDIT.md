# Production readiness audit: use, accessibility, search engines

Part of the audit of 2026-12-26 ([plan](AUDIT_PLAN.md)). Checked on the production build in Chromium.

## 1. For each person

| Person                   | What was done                                                                                                                                     | Result                                                                                                                                            |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| First-time customer      | On a 390 px phone: product, colour and size, cart, checkout with an empty form first, then a whole address, review, a double tap on "Place order" | One order. The empty form lists its 7 problems at the top and at each field. The last page says the number, the cash to pay and what happens next |
| Returning customer       | Signed in: account, orders, addresses, security                                                                                                   | No fault                                                                                                                                          |
| Customer on a slow phone | [PERFORMANCE_BASELINE.md](PERFORMANCE_BASELINE.md) §2                                                                                             | Readable in 1.3 to 2.3 s; buttons need 3.5 to 4.1 s (PA-15)                                                                                       |
| Seller                   | 12 pages at 390 and 1280 px: today, orders, one order, products, new product, stock, delivery, finance, reports, shipping, settings, messages     | No fault                                                                                                                                          |
| Person packing           | An order and the delivery page at 390 px                                                                                                          | No fault. Printing a label on a real printer is untried                                                                                           |
| Operator                 | Read, not used: `/admin/logistics` and `/admin/settings`                                                                                          | Held courier updates have no page (PA-10)                                                                                                         |

## 2. Accessibility

Automatic check with axe (WCAG 2.0, 2.1 and 2.2, level A and AA, and its best practices) on 13 storefront pages at 320, 390 (dark) and 1280 px, the filled cart, the checkout with errors, the open list of provinces, the review, the last page, 12 seller pages and 4 account pages. No page scrolls sideways. Each has one main heading.

What axe named, looked at by hand:

- **Contrast of the giant "Drip Nepal" in the footer.** It is decoration in the background, for which the rule makes an exception.
- **A small target on Shipping.** The bar with "Save" covered a row at that moment of scrolling. The row is whole when it is scrolled into view.
- **Hidden text outside a landmark in the seller's side bar.** A recommendation, not a rule of WCAG.

By keyboard, the first stop is "Skip to main content", and each of the next nine stops shows where it is. Automatic checks find perhaps a third of the problems. **A person with TalkBack on an Android phone is still needed.**

## 3. As an app on the phone (PWA)

Not built, and no document plans it. The shop has an icon for the home screen and a colour for the browser bar, but no manifest and no service worker, so it cannot be installed or opened without a network. It was not added: it is a new feature and a choice of the product owner. The launch does not need it.

## 4. Search engines

- `/robots.txt` allows all and names the sitemap. The worker writes the sitemap each night at 04:00 Nepal time, so on the first day it is missing until then.
- Home, listings, stores and products have a title, a description, a preview picture and a canonical link in the HTML of the server. A sorted list names the unsorted one, a page past the end and a search are not indexed.
- Products carry structured data with price, currency and stock.
- Sign-in, cart, checkout, account, seller and admin pages are kept out by a header.
- The legal pages had no canonical link: fixed (PA-09).
