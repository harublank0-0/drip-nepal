import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { appUrl } from '#config/storefront'
import { testBrowser } from '#tests/support/browser'
import { world } from '#tests/support/catalog'
import { headTagsOf, ogUrlsOf } from '#tests/support/inertia_pages'
import { useJobBoss } from '#tests/support/jobs'
import { setShopStatus } from '#tests/support/shops'
import {
  act,
  configureShipping,
  publishedPlain,
  publishedTee,
} from '#tests/support/storefront_products'

/*
 * The storefront product page (docs/08 §2.2, §11.2; ADR-0017 decisions 1,
 * 6 and 8; 01 FR-CAT-012, AC-FR-SRCH-005-4; 02 AC-J02-01, -02, -03, -07;
 * R1-S part 3d-ii-a). The products are made through the real operations.
 *
 * - T-UI-048: `/p/{slug}-{publicId}` renders `storefront/product` with the
 *   product as `getProduct` answers it (the images as URLs, none without a
 *   public store) and the server-rendered HTML names its title, price,
 *   details and canonical URL, and carries the JSON-LD `Product`: an
 *   `Offer` at the default variant's price for a product without axes, an
 *   `AggregateOffer` from the lowest to the highest price for one with
 *   axes, in stock or not as at render time, its text escaped.
 * - T-UI-054 (the buy area): delivery, payment and returns come before "Add to
 *   cart" in the server HTML, and the sticky bar is not in it (the stock line and
 *   the bar's states are `tests/unit/ui/buy_bar.spec.ts`).
 * - T-UI-015 (add to cart, R1-S part 4c): the server HTML has the button
 *   "Add to cart" with `aria-disabled="true"` and not `disabled` until every
 *   axis is chosen, and enabled with a preselected `?variant=`; a product
 *   without axes is complete at once; the quantity control offers 1 to
 *   min(10, what the chosen variant has to sell) and is disabled before a
 *   choice; a product whose every variant is sold out shows "Sold out" in
 *   place of the button and the quantity.
 * - T-CAT-004: another slug, no slug, another case or a Crockford alias
 *   answers 301 to the canonical path; a segment with no public ID, an
 *   unknown or overlong one, an unpublished product, or one of a shop not
 *   active is the 404 page.
 * - T-CAT-005 (the product part): the 301 keeps only `variant` and carries
 *   `Cache-Control: private, max-age=86400`.
 * - T-CAT-006 (the product part): the HTML names the canonical URL, without
 *   `variant`, and is not `noindex`; its `og:url`, the address a shared link is
 *   previewed from, is that canonical URL too, whatever query the page was opened
 *   with.
 */
type ProductProps = {
  product: {
    public_id: string
    title: string
    categories: { slug: string }[]
    media: { alt: string; src: string; srcset: string }[]
    shop: { name: string; return_policy: string }
    delivery: { zone_code: string }[]
  }
  seo: { canonical: string; json_ld: string }
}

async function props(path: string) {
  const browser = testBrowser()
  await browser.open('/')
  return (await browser.props(path)) as unknown as ProductProps
}

const request = (path: string) => testBrowser().request(path, { redirect: 'manual' })

function jsonLdText(html: string) {
  const match = /<script[^>]*type="application\/ld\+json"[^>]*>(.*?)<\/script>/s.exec(html)
  if (!match) throw new Error('no JSON-LD script')
  return match[1]
}

const jsonLd = (html: string) => JSON.parse(jsonLdText(html)) as Record<string, any>

// The rendered markup only: the page's props travel in the HTML too, as JSON.
const markup = (html: string) =>
  html.replaceAll(/<script[\s\S]*?<\/script>/g, '').replaceAll(/data-page="[^"]*"/g, '')

const canonicalOf = (slug: string, publicId: string) => `/p/${slug}-${publicId.toLowerCase()}`

test.group('T-UI-048 the storefront product page', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })

  test('T-UI-048 the page renders the product, its canonical URL and its offer', async ({
    assert,
  }) => {
    // What another shop delivers, and for how much, is on none of this shop's pages (T-SEC-001).
    await configureShipping(await world())
    const w = await world()
    const made = await publishedPlain(w, { priceMinor: 199900 })
    const path = canonicalOf('organic-cotton-crew-tee', made.publicId)
    const page = await props(path)
    assert.equal(page.product.public_id, made.publicId)
    assert.equal(page.product.title, 'Organic cotton crew tee')
    assert.deepEqual(
      page.product.categories.map((category) => category.slug),
      ['watches', 'analog-watches']
    )
    assert.equal(page.product.shop.return_policy, 'Returns within 7 days, unworn and with tags.')
    assert.deepEqual(
      page.product.delivery.map((zone) => zone.zone_code),
      ['ktm_valley', 'outside_valley']
    )
    assert.equal(page.seo.canonical, `${appUrl}${path}`)

    const response = await request(path)
    const html = await response.text()
    assert.equal(response.status, 200)
    assert.include(html, `<link rel="canonical" href="${appUrl}${path}"`)
    assert.notInclude(html, 'name="robots" content="noindex"')
    assert.match(html, /<h1[^>]*>Organic cotton crew tee<\/h1>/)
    assert.include(markup(html), 'Rs\u00a01,999')
    // FR-CAT-012's details, server-rendered (AC-J02-02).
    for (const text of [
      'Kathmandu Threads Pvt. Ltd.',
      'Wash cold, dry in shade.',
      '1 year',
      'Cash on delivery',
      'Returns within 7 days, unworn and with tags.',
      'The price includes all taxes.',
      // The zone's rate is the fallback of checkout's live rate (A-61), so it is not said as the fee.
      'Kathmandu Valley: about Rs\u00a0100',
      'Checkout shows the exact fee for your address.',
    ]) {
      assert.include(markup(html), text)
    }
    // T-UI-054: delivery, payment and returns come before "Add to cart" (08 §1.1), and the
    // phone's sticky bar is not in the server HTML: only a browser that has measured the
    // page's own button shows it.
    const text = markup(html)
    const buttonAt = text.indexOf('Add to cart')
    assert.isAbove(buttonAt, 0)
    for (const before of ['Delivery', 'Cash on delivery', 'Returns within 7 days']) {
      assert.isAbove(text.indexOf(before), 0, before)
      assert.isBelow(text.indexOf(before), buttonAt, `${before} comes before Add to cart`)
    }
    assert.notInclude(html, 'data-sticky-buy-bar')
    // Redesign 2 (08 note 142): the title is set in the display face, and the description and
    // the details close the buy column, after "Add to cart", leaving the other column to the photos.
    assert.match(html, /<h1[^>]*class="[^"]*font-display[^"]*"[^>]*>Organic cotton crew tee<\/h1>/)
    for (const after of ['Description', 'Details']) {
      assert.isAbove(text.indexOf(after), buttonAt, `${after} comes after Add to cart`)
    }
    // Inside the buy column, not merely after it: between the column's opening and the
    // description's heading no more <div>s close than open.
    const columnAt = html.indexOf('lg:col-span-5')
    const headingAt = html.indexOf('>Description</h2>')
    assert.isAbove(columnAt, 0)
    assert.isAbove(headingAt, columnAt)
    const between = html.slice(columnAt, headingAt)
    const depth = (between.match(/<div/g) ?? []).length - (between.match(/<\/div>/g) ?? []).length
    assert.isAtLeast(depth, 0, 'the description is inside the buy column')
    assert.deepEqual(jsonLd(html), {
      '@context': 'https://schema.org',
      '@type': 'Product',
      'name': 'Organic cotton crew tee',
      'description': '180 gsm, pre-shrunk.',
      'url': `${appUrl}${path}`,
      'offers': {
        '@type': 'Offer',
        'price': '1999.00',
        'priceCurrency': 'NPR',
        'availability': 'https://schema.org/InStock',
        'itemCondition': 'https://schema.org/NewCondition',
        'url': `${appUrl}${path}`,
      },
    })
  })

  test('T-UI-048 a product with axes offers its price range; sold out is out of stock', async ({
    assert,
  }) => {
    const w = await world()
    const made = await publishedTee(w)
    const path = canonicalOf('organic-cotton-crew-tee', made.publicId)
    const page = await props(path)
    // No public store in the tests: the images name no URL, but keep their alt text.
    assert.deepEqual(
      page.product.media.map((item) => [item.alt, item.src, item.srcset]),
      [
        ['Organic cotton crew tee', '', ''],
        ['Black tee, back', '', ''],
      ]
    )
    const response = await request(path)
    const html = await response.text()
    assert.include(markup(html), 'Rs\u00a01,299 – Rs\u00a01,399')
    // The variants' prices differ, so no single saving is shown.
    assert.notInclude(markup(html), '% off')
    assert.deepInclude(jsonLd(html).offers, {
      '@type': 'AggregateOffer',
      'lowPrice': '1299.00',
      'highPrice': '1399.00',
      'offerCount': 3,
      'priceCurrency': 'NPR',
      'availability': 'https://schema.org/InStock',
    })
    await db
      .from('inventory_items')
      .whereIn('variant_id', [...made.variants.values()])
      .update({ on_hand: 0, reserved: 0 })
    const soldOut = await request(path)
    const soldOutHtml = await soldOut.text()
    assert.equal(soldOut.status, 200)
    assert.equal(jsonLd(soldOutHtml).offers.availability, 'https://schema.org/OutOfStock')
    assert.include(markup(soldOutHtml), 'Sold out')
  })

  test('T-UI-048 a compare-at price shows the saving, rounded down', async ({ assert }) => {
    const w = await world()
    const made = await publishedPlain(w, { priceMinor: 199900 })
    await db
      .from('product_variants')
      .where('id', made.variants.get('PL')!)
      .update({ compare_at_price_minor: 250000 })
    const page = await request(canonicalOf('organic-cotton-crew-tee', made.publicId))
    const html = await page.text()
    assert.include(markup(html), 'Rs\u00a02,500')
    assert.include(markup(html), '20% off')
  })

  test('T-UI-048 the JSON-LD escapes text that could close the script', async ({ assert }) => {
    const w = await world()
    const description = 'Soft </script><script>alert(1)</script> & light'
    const made = await publishedPlain(w, { description })
    const page = await request(canonicalOf('organic-cotton-crew-tee', made.publicId))
    const html = await page.text()
    assert.notInclude(html, '</script><script>alert(1)')
    // No `<` at all in the script: each one is written \u003c.
    assert.notInclude(jsonLdText(html), '<')
    assert.include(jsonLdText(html), '\\u003c/script\\u003e')
    assert.equal(jsonLd(html).description, description)
  })
})

test.group('T-UI-015 the variant a shared link names', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })

  test('T-UI-015 a link to a variant with stock preselects it on the server', async ({
    assert,
  }) => {
    const w = await world()
    const made = await publishedTee(w)
    const path = canonicalOf('organic-cotton-crew-tee', made.publicId)
    const blackM = made.variants.get('BM')!
    const linked = (await props(`${path}?variant=${blackM}`)) as unknown as ProductProps & {
      selection: { variant_id: string | null; sold_out_variant_id: string | null }
    }
    assert.deepEqual(linked.selection, { variant_id: blackM, sold_out_variant_id: null })
    const response = await request(`${path}?variant=${blackM}`)
    const html = markup(await response.text())
    // Black and M are chosen in the server HTML, with that variant's price and saving.
    for (const [axis, value] of [
      ['color', 'black'],
      ['apparel_size', 'm'],
    ]) {
      assert.match(html, new RegExp(`<input[^>]*id="axis-${axis}-${value}"[^>]*checked=""`))
    }
    assert.include(html, 'Rs\u00a01,299')
    assert.notInclude(html, 'Rs\u00a01,299 – Rs\u00a01,399')
    assert.include(html, '18% off')
    assert.include(html, 'Only 2 left')
    // Black L has no stock: it stays shown, disabled, and says so.
    assert.match(html, /<input[^>]*id="axis-apparel_size-l"[^>]*disabled=""/)
    const sizeL = /<input[^>]*id="axis-apparel_size-l"[^>]*>/.exec(html)?.[0] ?? ''
    assert.include(sizeL, 'aria-label="L, sold out"')
    assert.include(html, 'Sold out in Black: L')
  })

  test('T-UI-015 the price of the chosen variant replaces the range', async ({ assert }) => {
    const w = await world()
    const made = await publishedTee(w)
    const path = canonicalOf('organic-cotton-crew-tee', made.publicId)
    const blackL = made.variants.get('BL')!
    await db.from('inventory_items').where('variant_id', blackL).update({ on_hand: 4 })
    const response = await request(`${path}?variant=${blackL}`)
    const html = markup(await response.text())
    assert.include(html, 'Rs\u00a01,399')
    assert.notInclude(html, 'Rs\u00a01,299')
    assert.notInclude(html, 'Only')
  })

  test('T-UI-015 a link to a sold-out variant says so; any other value is ignored', async ({
    assert,
  }) => {
    const w = await world()
    const made = await publishedTee(w)
    const path = canonicalOf('organic-cotton-crew-tee', made.publicId)
    const blackL = made.variants.get('BL')!
    const soldOut = (await props(`${path}?variant=${blackL}`)) as unknown as ProductProps & {
      selection: { variant_id: string | null; sold_out_variant_id: string | null }
    }
    assert.deepEqual(soldOut.selection, { variant_id: null, sold_out_variant_id: blackL })
    const soldOutPage = await request(`${path}?variant=${blackL}`)
    const html = markup(await soldOutPage.text())
    assert.include(html, 'The option in your link (Black, L) is sold out.')
    // No option is chosen. After the header, whose theme menu always has its stored choice checked.
    const content = html.slice(html.indexOf('</header>'))
    assert.isAbove(html.indexOf('</header>'), 0)
    assert.notMatch(content, /<input[^>]*type="radio"[^>]*checked=""/)
    for (const value of [
      'nope',
      made.variants.get('PL') ?? '00000000-0000-0000-0000-000000000000',
    ]) {
      const ignored = (await props(`${path}?variant=${value}`)) as unknown as {
        selection: { variant_id: string | null; sold_out_variant_id: string | null }
      }
      assert.deepEqual(ignored.selection, { variant_id: null, sold_out_variant_id: null })
    }
  })
})

// The "Add to cart" button's tag, the quantity select's tag and its options, from the server HTML.
function addToCart(html: string) {
  const text = markup(html)
  return {
    button: /<button[^>]*>Add to cart<\/button>/.exec(text)?.[0] ?? null,
    select: /<select[^>]*>/.exec(text)?.[0] ?? null,
    options: [...text.matchAll(/<option[^>]*value="(\d+)"[^>]*>/g)].map((match) =>
      Number(match[1])
    ),
    text,
  }
}

async function addToCartOf(path: string) {
  const response = await request(path)
  return addToCart(await response.text())
}

const range = (to: number) => Array.from({ length: to }, (_, index) => index + 1)

test.group('T-UI-015 Add to cart on the server', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })

  test('T-UI-015 before every axis is chosen the button is aria-disabled, not disabled, and the quantity waits [AC-J02-04]', async ({
    assert,
  }) => {
    const w = await world()
    const made = await publishedTee(w)
    const path = canonicalOf('organic-cotton-crew-tee', made.publicId)
    // No choice, and a link to a sold-out variant (nothing is preselected for it).
    for (const url of [path, `${path}?variant=${made.variants.get('BL')!}`]) {
      const page = await addToCartOf(url)
      assert.isNotNull(page.button, url)
      assert.include(page.button!, 'aria-disabled="true"', url)
      assert.include(page.button!, 'type="button"', url)
      assert.notMatch(page.button!, /\sdisabled(=|\s|>)/, url)
      // The quantity is disabled and offers 1 only.
      assert.match(page.select!, /\sdisabled(=|\s|>)/, url)
      assert.deepEqual(page.options, [1], url)
    }
  })

  test('T-UI-015 a preselected variant enables the button and offers 1 to what it has to sell [AC-FR-SRCH-004-3]', async ({
    assert,
  }) => {
    const w = await world()
    const made = await publishedTee(w)
    const path = canonicalOf('organic-cotton-crew-tee', made.publicId)
    // Black M has 3 on hand and 1 reserved: 2 to sell.
    const blackM = await addToCartOf(`${path}?variant=${made.variants.get('BM')!}`)
    assert.isNotNull(blackM.button)
    assert.notMatch(blackM.button!, /aria-disabled="/)
    assert.notMatch(blackM.select!, /\sdisabled(=|\s|>)/)
    assert.deepEqual(blackM.options, [1, 2])
    // White M has 15 to sell, shown and capped as 10.
    const whiteM = await addToCartOf(`${path}?variant=${made.variants.get('WM')!}`)
    assert.notMatch(whiteM.button!, /aria-disabled="/)
    assert.deepEqual(whiteM.options, range(10))
  })

  test('T-UI-015 a product without axes is complete at once [AC-J02-04]', async ({ assert }) => {
    const w = await world()
    const made = await publishedPlain(w, { onHand: 4 })
    const page = await addToCartOf(canonicalOf('organic-cotton-crew-tee', made.publicId))
    assert.isNotNull(page.button)
    assert.notMatch(page.button!, /aria-disabled="/)
    assert.deepEqual(page.options, range(4))
  })

  test('T-UI-015 every variant sold out replaces the button and the quantity with "Sold out"', async ({
    assert,
  }) => {
    const w = await world()
    const made = await publishedTee(w)
    await db
      .from('inventory_items')
      .whereIn('variant_id', [...made.variants.values()])
      .update({ on_hand: 0, reserved: 0 })
    const page = await addToCartOf(canonicalOf('organic-cotton-crew-tee', made.publicId))
    assert.isNull(page.button)
    assert.isNull(page.select)
    assert.notInclude(page.text, 'Add to cart')
    assert.include(page.text, 'Sold out')
    // The product page itself stays 200 (08 §11.2), and the text is there once, not twice.
    assert.lengthOf(page.text.match(/<p[^>]*>Sold out<\/p>/g) ?? [], 1)
  })
})

test.group('T-CAT-004 the product path', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })

  test('T-CAT-004 any other form of the path answers 301 to the canonical one', async ({
    assert,
  }) => {
    const w = await world()
    const made = await publishedPlain(w)
    // A public ID with a 0 and a 1, so the aliases O, I and L stand for them.
    const id = '0A1B0C1D'
    await db.from('products').where('id', made.productId).update({ public_id: id })
    const canonical = canonicalOf('organic-cotton-crew-tee', id)
    for (const path of [
      `/p/old-name-${id}`,
      `/p/${id}`,
      `/p/organic-cotton-crew-tee-${id}`,
      '/p/organic-cotton-crew-tee-OAlBOCID',
      '/p/organic-cotton-crew-tee-oaiboc1d',
    ]) {
      const response = await request(path)
      assert.equal(response.status, 301, path)
      assert.equal(response.headers.get('location'), canonical, path)
    }
  })

  test('T-CAT-004 a path with no public ID, or a product not shown, is the 404 page', async ({
    assert,
  }) => {
    const w = await world()
    const made = await publishedPlain(w)
    const canonical = canonicalOf('organic-cotton-crew-tee', made.publicId)
    for (const path of [
      '/p/abc',
      '/p/tee-ZZZZZZZU',
      `/p/${'a'.repeat(120)}-${made.publicId}`,
      '/p/tee-ZZZZZZZZ',
    ]) {
      const response = await request(path)
      assert.equal(response.status, 404, path)
    }
    await setShopStatus(w.shop.shopId, 'suspended')
    const suspended = await request(canonical)
    assert.equal(suspended.status, 404)
  })

  test('T-CAT-004 an unpublished product is the 404 page', async ({ assert }) => {
    const w = await world()
    const made = await publishedPlain(w)
    const unpublished = await act(w, made.productId, 'unpublish')
    assert.equal(unpublished.status, 200, unpublished.text)
    const response = await request(canonicalOf('organic-cotton-crew-tee', made.publicId))
    assert.equal(response.status, 404)
  })
})

test.group('T-CAT-005 the product redirect keeps only its parameter', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })

  test('T-CAT-005 a 301 keeps only variant and is cached for a day', async ({ assert }) => {
    const w = await world()
    const made = await publishedPlain(w)
    const canonical = canonicalOf('organic-cotton-crew-tee', made.publicId)
    const response = await request(`/p/x-${made.publicId}?variant=abc&utm_source=feed`)
    assert.equal(response.status, 301)
    assert.equal(response.headers.get('location'), `${canonical}?variant=abc`)
    assert.equal(response.headers.get('cache-control'), 'private, max-age=86400')
    const plain = await request(`/p/${made.publicId}`)
    assert.equal(plain.headers.get('location'), canonical)
    assert.equal(plain.headers.get('cache-control'), 'private, max-age=86400')
    // The canonical path itself is served whatever else its query holds.
    const served = await request(`${canonical}?utm_source=feed`)
    assert.equal(served.status, 200)
  })
})

test.group('T-CAT-006 the product page names its URL', (group) => {
  group.setup(async () => {
    await useJobBoss()
  })

  test('T-CAT-006 the server-rendered HTML names the canonical URL and is indexable', async ({
    assert,
  }) => {
    const w = await world()
    const made = await publishedPlain(w)
    const path = canonicalOf('organic-cotton-crew-tee', made.publicId)
    const response = await request(`${path}?variant=abc`)
    const html = await response.text()
    assert.include(html, `<link rel="canonical" href="${appUrl}${path}"`)
    assert.notInclude(html, 'name="robots" content="noindex"')
    assert.equal(jsonLd(html).url, `${appUrl}${path}`)
  })

  test('T-CAT-006 og:url is the canonical URL, also when the page is opened with a query string', async ({
    assert,
  }) => {
    const w = await world()
    const made = await publishedPlain(w)
    const path = canonicalOf('organic-cotton-crew-tee', made.publicId)
    for (const query of ['', '?variant=abc', '?utm_source=feed&fbclid=x']) {
      const response = await request(`${path}${query}`)
      assert.equal(response.status, 200, query)
      const html = await response.text()
      const urls = ogUrlsOf(html)
      // The control: the tag is there, and every one of them is the canonical URL, not the address asked for.
      assert.isAtLeast(urls.length, 1, query)
      assert.deepEqual([...new Set(urls)], [`${appUrl}${path}`], query)
      assert.isAtLeast(headTagsOf(html).length, 5, query)
    }
  })
})
