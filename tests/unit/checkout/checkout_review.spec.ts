import { test } from '@japa/runner'
import type { Problem } from '#shared/api/problem'
import {
  accountStillSignedIn,
  blockersOf,
  cartHasNoLines,
  changesBetween,
  checkPhase,
  CLOCK_TOLERANCE_MS,
  firstAffectedShop,
  groupProblems,
  guestQuoteBody,
  hasPriceChange,
  intentActionFor,
  isBlocked,
  isFixedInCart,
  isQuote,
  lineLabel,
  lineProblems,
  lookupOf,
  matchesIntent,
  noteTooLong,
  paymentProblems,
  placeOrderBody,
  placeOutcomeOf,
  placedOrderOf,
  placedSince,
  quoteOutcomeOf,
  retryAfterRefresh,
  retryIfSessionLives,
  reviewErrorsOf,
  sessionEnded,
  shopIndexOf,
  undeliverableShops,
  type GuestValues,
  type IntentAction,
  type PlacedOrder,
  type SendResult,
  type Quote,
  type QuoteBody,
  type QuoteProblem,
  type QuoteShop,
} from '#shared/ui/checkout_review'

/*
 * T-UI-017 (the client part, the review step's rules): what blocks "Place order",
 * which group a problem is about, what a 409 `PRICE_CHANGED` changed, the exact
 * `placeOrder` body, and what each failed call means for the page (docs/08
 * §11.3 "At checkout", §11.4 "Outcomes of 'Place order'"; 06 §13.4; 01
 * AC-FR-CART-002-2; 02 AC-J05-06 to AC-J05-09, AC-J05-17; R1-S part 4g-ii). The
 * server decides every amount and problem; these only read what it sent. A line
 * the server will refuse blocks and is fixed in the cart, a line whose price
 * changed blocks until the customer accepts the new price on the review step,
 * and the quote that follows the acceptance has no such problem. R1-S part
 * 4g-iii-a adds the rule that finds an order whose answer was lost: an order is
 * the one asked for when it was placed no earlier than the intent's `sent_at`
 * minus 5 minutes and its total is the one the intent asked for (08 §11.4
 * "Checking your order…"; 02 AC-J05-12, AC-J05-18). R1-S part 4g-iii-b adds the
 * answers that mean a signed-in customer's session ended (403 `FORBIDDEN`, 422
 * `unknown_field` at `address_id`, 401), which are not that on a guest's page, and
 * the guest's one retry after a fresh token (08 §7.1 "Session expiry", §11.4 rule 4;
 * 07 §3.3).
 */
const npr = (amountMinor: number) => ({ amount_minor: amountMinor, currency: 'NPR' })

function shop(
  slug: string,
  lines: { id: string; price: number; quantity?: number }[],
  fee: number | null = 10000
): QuoteShop {
  const subtotal = lines.reduce((sum, line) => sum + line.price * (line.quantity ?? 1), 0)
  return {
    shop: { slug, name: slug.toUpperCase() },
    lines: lines.map((line) => ({
      cart_item_id: line.id,
      title: `Tee ${line.id}`,
      variant_label: 'Size: M',
      quantity: line.quantity ?? 1,
      unit_price: npr(line.price),
      line_total: npr(line.price * (line.quantity ?? 1)),
    })),
    items_subtotal: npr(subtotal),
    shipping_fee: fee === null ? null : npr(fee),
    total: fee === null ? null : npr(subtotal + fee),
    delivery_estimate_days: fee === null ? null : { min: 2, max: 4 },
  }
}

function quote(shops: QuoteShop[], problems: QuoteProblem[] = [], codAvailable = true): Quote {
  return {
    cart_version: 14,
    payment_methods: [{ method: 'cod', available: codAvailable }],
    shops,
    grand_total: npr(shops.reduce((sum, group) => sum + (group.total?.amount_minor ?? 0), 0)),
    problems,
  }
}

const problem = (field: string, code: string, message = code): QuoteProblem => ({
  field,
  code,
  message,
})

const failure = (code: string, status: number, extra: Partial<Problem> = {}): Problem => ({
  type: 'about:blank',
  title: code,
  status,
  code,
  request_id: 'r1',
  ...extra,
})

test.group('T-UI-017 the review step: problems and blockers', () => {
  const clean = quote([shop('a', [{ id: 'l1', price: 129900 }])])

  test('T-UI-017 a clean quote blocks nothing', ({ assert }) => {
    assert.deepEqual(blockersOf(clean), {
      lines: false,
      price: false,
      delivery: false,
      payment: false,
    })
    assert.isFalse(isBlocked(blockersOf(clean)))
  })

  test(
    'T-UI-017 a line the server will refuse blocks: sold out, no longer offered, short of stock {code}'
  )
    .with([{ code: 'out_of_stock' }, { code: 'unavailable' }, { code: 'insufficient_stock' }])
    .run(({ assert }, { code }) => {
      const flagged = quote(
        [shop('a', [{ id: 'l1', price: 1 }])],
        [problem('shops.0.lines.0', code)]
      )
      assert.isTrue(blockersOf(flagged).lines)
      assert.isTrue(isBlocked(blockersOf(flagged)))
    })

  test('T-UI-017 a line whose price changed blocks, and is not one to fix in the cart [06 §13.4, AC-FR-CART-002-2]', ({
    assert,
  }) => {
    const changed = quote(
      [shop('a', [{ id: 'l1', price: 1 }])],
      [problem('shops.0.lines.0', 'price_changed')]
    )
    assert.deepEqual(blockersOf(changed), {
      lines: false,
      price: true,
      delivery: false,
      payment: false,
    })
    assert.isTrue(isBlocked(blockersOf(changed)))
    assert.lengthOf(lineProblems(changed, 0, 0), 1)
    assert.isTrue(hasPriceChange(lineProblems(changed, 0, 0)))
    assert.isFalse(isFixedInCart('price_changed'))
    for (const code of ['out_of_stock', 'unavailable', 'insufficient_stock']) {
      assert.isTrue(isFixedInCart(code), code)
    }
  })

  test('T-UI-017 after the price is accepted the new quote has no such problem, and blocks nothing [AC-J05-06]', ({
    assert,
  }) => {
    const before = quote(
      [shop('a', [{ id: 'l1', price: 139900 }])],
      [problem('shops.0.lines.0', 'price_changed')]
    )
    // `updateCartItem` takes the current price as the one added; the next quote is clean.
    const after = quote([shop('a', [{ id: 'l1', price: 139900 }])])
    assert.isTrue(blockersOf(before).price)
    assert.deepEqual(blockersOf(after), {
      lines: false,
      price: false,
      delivery: false,
      payment: false,
    })
    assert.isFalse(isBlocked(blockersOf(after)))
    assert.isFalse(hasPriceChange(lineProblems(after, 0, 0)))
  })

  test('T-UI-017 a price to accept and a line to fix block together, each on its own flag', ({
    assert,
  }) => {
    const both = quote(
      [
        shop('a', [
          { id: 'l1', price: 1 },
          { id: 'l2', price: 1 },
        ]),
      ],
      [problem('shops.0.lines.0', 'price_changed'), problem('shops.0.lines.1', 'out_of_stock')]
    )
    assert.deepEqual(blockersOf(both), {
      lines: true,
      price: true,
      delivery: false,
      payment: false,
    })
  })

  test('T-UI-017 a line is called by its title and, when it has one, its variant', ({ assert }) => {
    assert.equal(
      lineLabel({ title: 'Crew tee', variant_label: 'Colour: Black / Size: M' }),
      'Crew tee, Colour: Black / Size: M'
    )
    assert.equal(lineLabel({ title: 'Watch', variant_label: '' }), 'Watch')
  })

  test('T-UI-017 a shop that does not deliver blocks, and is found by its index [AC-J05-08]', ({
    assert,
  }) => {
    const split = quote(
      [shop('a', [{ id: 'l1', price: 1 }]), shop('b', [{ id: 'l2', price: 1 }], null)],
      [problem('shops.1', 'delivery_not_available', 'B does not deliver to Lalitpur.')]
    )
    assert.deepEqual(blockersOf(split), {
      lines: false,
      price: false,
      delivery: true,
      payment: false,
    })
    assert.deepEqual(undeliverableShops(split), [1])
    assert.lengthOf(groupProblems(split, 0), 0)
    assert.lengthOf(groupProblems(split, 1), 1)
  })

  test('T-UI-017 COD over its limit blocks, with the server wording [AC-J05-09]', ({ assert }) => {
    const over = quote(
      [shop('a', [{ id: 'l1', price: 1 }])],
      [
        problem(
          'payment_method',
          'cod_limit_exceeded',
          'Cash on delivery is available up to Rs 20,000'
        ),
      ],
      false
    )
    assert.deepEqual(blockersOf(over), {
      lines: false,
      price: false,
      delivery: false,
      payment: true,
    })
    assert.deepEqual(
      paymentProblems(over).map((entry) => entry.message),
      ['Cash on delivery is available up to Rs 20,000']
    )
  })

  test('T-UI-017 COD unavailable without a problem still blocks, and so does no COD at all', ({
    assert,
  }) => {
    assert.isTrue(blockersOf(quote([shop('a', [{ id: 'l1', price: 1 }])], [], false)).payment)
    assert.isTrue(blockersOf({ ...clean, payment_methods: [] }).payment)
  })

  test('T-UI-017 the first group a refusal is about is the lowest index with a line to fix or no delivery, and only then one with a price to accept [AC-J05-15]', ({
    assert,
  }) => {
    const refused = quote(
      [
        shop('a', [{ id: 'l1', price: 1 }]),
        shop('b', [{ id: 'l2', price: 1 }]),
        shop('c', [{ id: 'l3', price: 1 }], null),
      ],
      [
        problem('shops.2', 'delivery_not_available'),
        problem('shops.1.lines.0', 'out_of_stock'),
        problem('shops.0.lines.0', 'price_changed'),
      ]
    )
    assert.equal(firstAffectedShop(refused), 1)
    assert.isNull(firstAffectedShop(clean))
    // With nothing but a price to accept, the group of that line is the one.
    assert.equal(
      firstAffectedShop(
        quote(
          [shop('a', [{ id: 'l1', price: 1 }]), shop('b', [{ id: 'l2', price: 1 }])],
          [problem('shops.1.lines.0', 'price_changed')]
        )
      ),
      1
    )
  })

  test('T-UI-017 a shop is found in a quote by its slug, and is null once its lines have left', ({
    assert,
  }) => {
    const two = quote([shop('a', [{ id: 'l1', price: 1 }]), shop('b', [{ id: 'l2', price: 1 }])])
    assert.equal(shopIndexOf(two, 'b'), 1)
    assert.equal(shopIndexOf(two, 'a'), 0)
    assert.isNull(shopIndexOf(two, 'c'))
  })
})

test.group('T-UI-017 the review step: what a price change changed', () => {
  test('T-UI-017 the group and line whose price moved are the changed ones, the rest are not [AC-J05-06]', ({
    assert,
  }) => {
    const before = quote([
      shop('a', [{ id: 'l1', price: 129900, quantity: 2 }]),
      shop('b', [{ id: 'l2', price: 350000 }], 15000),
    ])
    const after = quote([
      shop('a', [{ id: 'l1', price: 129900, quantity: 2 }]),
      shop('b', [{ id: 'l2', price: 370000 }], 15000),
    ])
    assert.deepEqual(changesBetween(before, after), { shops: [1], lines: ['l2'] })
  })

  test('T-UI-017 a price that went down is a change too [AC-J05-17]', ({ assert }) => {
    const before = quote([shop('a', [{ id: 'l1', price: 450000 }])])
    const after = quote([shop('a', [{ id: 'l1', price: 430000 }])])
    assert.deepEqual(changesBetween(before, after), { shops: [0], lines: ['l1'] })
  })

  test('T-UI-017 a new delivery fee changes the group but no line', ({ assert }) => {
    const before = quote([shop('a', [{ id: 'l1', price: 1000 }], 10000)])
    const after = quote([shop('a', [{ id: 'l1', price: 1000 }], 15050)])
    assert.deepEqual(changesBetween(before, after), { shops: [0], lines: [] })
  })

  test('T-UI-017 a quote that is the same changes nothing, and a new group is a change', ({
    assert,
  }) => {
    const same = quote([shop('a', [{ id: 'l1', price: 1000 }])])
    assert.deepEqual(changesBetween(same, same), { shops: [], lines: [] })
    const grown = quote([
      shop('a', [{ id: 'l1', price: 1000 }]),
      shop('b', [{ id: 'l2', price: 5 }]),
    ])
    assert.deepEqual(changesBetween(same, grown), { shops: [1], lines: ['l2'] })
  })

  test('T-UI-017 a group that stops being deliverable is a change', ({ assert }) => {
    const before = quote([shop('a', [{ id: 'l1', price: 1000 }])])
    const after = quote([shop('a', [{ id: 'l1', price: 1000 }], null)])
    assert.deepEqual(changesBetween(before, after), { shops: [0], lines: [] })
  })
})

test.group('T-UI-017 the placeOrder body', () => {
  const priced = quote([shop('a', [{ id: 'l1', price: 129900 }])])
  const signedIn: QuoteBody = { address_id: 'addr-1', payment_method: 'cod' }
  const guestValues: GuestValues = {
    guest: { name: '  Sita Shrestha ', phone: '984 123 4567', email: ' sita@example.com ' },
    address: {
      province_code: '3',
      district_code: '306',
      local_level_code: '30608',
      ward_no: '5',
      area_tole: ' Thamel ',
      street_landmark: ' ',
      location: null,
      location_for: '',
    },
  }

  test('T-UI-017 a signed-in body has the five members, in order, and no note when it is blank', ({
    assert,
  }) => {
    const body = placeOrderBody(signedIn, priced, '   ', false)
    assert.deepEqual(body, {
      address_id: 'addr-1',
      payment_method: 'cod',
      expected_grand_total_minor: 139900,
      cart_version: 14,
    })
    assert.equal(
      JSON.stringify(body),
      '{"address_id":"addr-1","payment_method":"cod","expected_grand_total_minor":139900,"cart_version":14}'
    )
  })

  test('T-UI-017 a note is sent trimmed, last', ({ assert }) => {
    const body = placeOrderBody(signedIn, priced, '  Ring twice  ', false)
    assert.deepEqual(Object.keys(body!), [
      'address_id',
      'payment_method',
      'expected_grand_total_minor',
      'cart_version',
      'customer_note',
    ])
    assert.equal((body as { customer_note: string }).customer_note, 'Ring twice')
  })

  test('T-UI-017 a guest has no body until the 18+ box is ticked, then it carries the confirmation [AC-FR-CHK-001-6]', ({
    assert,
  }) => {
    const quoted = guestQuoteBody(guestValues)
    assert.isNull(placeOrderBody(quoted, priced, '', false))
    assert.deepEqual(placeOrderBody(quoted, priced, '', true), {
      guest: {
        name: 'Sita Shrestha',
        phone: '+9779841234567',
        email: 'sita@example.com',
        age_confirmed: true,
      },
      address: {
        province_code: '3',
        district_code: '306',
        local_level_code: '30608',
        ward_no: 5,
        area_tole: 'Thamel',
      },
      payment_method: 'cod',
      expected_grand_total_minor: 139900,
      cart_version: 14,
    })
  })

  test('T-UI-017 a guest quote body trims, converts the phone to E.164 and leaves blanks out', ({
    assert,
  }) => {
    const body = guestQuoteBody({
      guest: { name: 'Sita', phone: '+977 984-123-4567', email: '' },
      address: { ...guestValues.address, street_landmark: ' Near the Garden of Dreams ' },
    })
    assert.deepEqual(body, {
      guest: { name: 'Sita', phone: '+9779841234567' },
      address: {
        province_code: '3',
        district_code: '306',
        local_level_code: '30608',
        ward_no: 5,
        area_tole: 'Thamel',
        street_landmark: 'Near the Garden of Dreams',
      },
      payment_method: 'cod',
    })
    // A number the rule does not read goes as typed, for the server to refuse.
    const odd = guestQuoteBody({ ...guestValues, guest: { ...guestValues.guest, phone: '12345' } })
    assert.equal('guest' in odd && odd.guest.phone, '12345')
  })

  test('T-UI-017 the note is counted in code points after NFC, at most 500', ({ assert }) => {
    assert.isFalse(noteTooLong('a'.repeat(500)))
    assert.isTrue(noteTooLong('a'.repeat(501)))
    // A character outside the BMP is one code point, though two UTF-16 units.
    assert.isFalse(noteTooLong('\u{1F600}'.repeat(500)))
    assert.isTrue(noteTooLong('\u{1F600}'.repeat(501)))
    // Composed and decomposed forms count alike after NFC.
    assert.isFalse(noteTooLong('e\u0301'.repeat(500)))
    assert.isFalse(noteTooLong(`  ${'a'.repeat(500)}  `))
  })
})

test.group('T-UI-017 what a failed call means', () => {
  const fresh = quote([shop('a', [{ id: 'l1', price: 1 }])])

  test('T-UI-017 PRICE_CHANGED with a quote is a price change, without a readable one a refusal [AC-J05-06]', ({
    assert,
  }) => {
    assert.deepEqual(placeOutcomeOf(failure('PRICE_CHANGED', 409, { quote: fresh }), false), {
      kind: 'price_changed',
      quote: fresh,
    })
    assert.deepEqual(placeOutcomeOf(failure('PRICE_CHANGED', 409), false), { kind: 'refused' })
    assert.deepEqual(
      placeOutcomeOf(failure('PRICE_CHANGED', 409, { quote: { shops: 1 } }), false),
      {
        kind: 'refused',
      }
    )
    assert.isTrue(isQuote(fresh))
    assert.isFalse(isQuote(null))
    assert.isFalse(isQuote({ ...fresh, grand_total: 5 }))
  })

  test(
    'T-UI-017 the business refusals the server did not store are refusals: {code} [AC-J05-07 to -09]'
  )
    .with([
      { code: 'OUT_OF_STOCK', status: 409 },
      { code: 'CART_CHANGED', status: 409 },
      { code: 'DELIVERY_NOT_AVAILABLE', status: 422 },
      { code: 'COD_LIMIT_EXCEEDED', status: 422 },
    ])
    .run(({ assert }, { code, status }) => {
      assert.deepEqual(placeOutcomeOf(failure(code, status), false), { kind: 'refused' })
    })

  test('T-UI-017 the other answers with a meaning of their own', ({ assert }) => {
    assert.deepEqual(placeOutcomeOf(failure('VALIDATION_FAILED', 422), false), { kind: 'invalid' })
    assert.deepEqual(placeOutcomeOf(failure('EMAIL_NOT_VERIFIED', 403), false), {
      kind: 'unverified',
    })
    assert.deepEqual(placeOutcomeOf(failure('RATE_LIMITED', 429), false), { kind: 'rate_limited' })
    assert.deepEqual(placeOutcomeOf(failure('PROVIDER_UNAVAILABLE', 503), false), {
      kind: 'paused',
    })
  })

  test('T-UI-017 everything else is unknown, and the intent stays sent: {code}')
    .with([
      { code: 'INTERNAL', status: 500 },
      { code: 'IDEMPOTENCY_IN_PROGRESS', status: 409 },
      { code: 'IDEMPOTENCY_KEY_REUSED', status: 422 },
      { code: 'IDEMPOTENCY_KEY_REQUIRED', status: 400 },
      { code: 'ACCOUNT_SUSPENDED', status: 403 },
      { code: 'UNAUTHENTICATED', status: 401 },
      { code: 'NOT_FOUND', status: 404 },
    ])
    .run(({ assert }, { code, status }) => {
      assert.deepEqual(placeOutcomeOf(failure(code, status), false), { kind: 'unknown' })
    })

  test('T-UI-017 a 404 on a signed-in page is the saved address, gone since the quote [08 §11.4]', ({
    assert,
  }) => {
    assert.deepEqual(placeOutcomeOf(failure('NOT_FOUND', 404), true), { kind: 'address_gone' })
  })

  // The three answers that mean the server no longer knows the account (docs/07 §3.3).
  const ended: { row: string; answer: Problem }[] = [
    { row: '403 FORBIDDEN, the stale token', answer: failure('FORBIDDEN', 403) },
    {
      row: '422 unknown_field at address_id, the guest validator refusing the account body',
      answer: failure('VALIDATION_FAILED', 422, {
        errors: [
          { field: 'address_id', code: 'unknown_field', message: 'Unknown field' },
          { field: 'guest', code: 'required', message: 'Required' },
        ],
      }),
    },
    { row: '401 UNAUTHENTICATED', answer: failure('UNAUTHENTICATED', 401) },
  ]

  for (const { row, answer } of ended) {
    test(`T-UI-017 ${row} is the end of a signed-in customer's session, for placeOrder and quoteCheckout [08 §7.1, 07 §3.3]`, ({
      assert,
    }) => {
      assert.isTrue(sessionEnded(answer))
      assert.deepEqual(placeOutcomeOf(answer, true), { kind: 'session_ended' })
      // `guest` is false for a signed-in customer's body.
      assert.equal(quoteOutcomeOf(answer, false), 'session_ended')
    })

    test(`T-UI-017 ${row} is not the end of a session on a guest's page`, ({ assert }) => {
      assert.notDeepEqual(placeOutcomeOf(answer, false), { kind: 'session_ended' })
      assert.notEqual(quoteOutcomeOf(answer, true), 'session_ended')
    })
  }

  test('T-UI-017 on a guest page the stale token and 401 are unknown for placeOrder, a failed quote for quoteCheckout', ({
    assert,
  }) => {
    assert.deepEqual(placeOutcomeOf(failure('FORBIDDEN', 403), false), { kind: 'unknown' })
    assert.deepEqual(placeOutcomeOf(failure('UNAUTHENTICATED', 401), false), { kind: 'unknown' })
    assert.equal(quoteOutcomeOf(failure('FORBIDDEN', 403), true), 'failed')
    assert.equal(quoteOutcomeOf(failure('UNAUTHENTICATED', 401), true), 'failed')
  })

  test('T-UI-017 the other answers of a signed-in page are what they were, 403 EMAIL_NOT_VERIFIED and ACCOUNT_SUSPENDED first [07 §3.3]', ({
    assert,
  }) => {
    assert.isFalse(sessionEnded(failure('EMAIL_NOT_VERIFIED', 403)))
    assert.isFalse(sessionEnded(failure('ACCOUNT_SUSPENDED', 403)))
    assert.deepEqual(placeOutcomeOf(failure('EMAIL_NOT_VERIFIED', 403), true), {
      kind: 'unverified',
    })
    assert.deepEqual(placeOutcomeOf(failure('ACCOUNT_SUSPENDED', 403), true), { kind: 'unknown' })
    assert.equal(quoteOutcomeOf(failure('EMAIL_NOT_VERIFIED', 403), false), 'unverified')
    // A 422 about the note, or one that names address_id for another reason, is still a validation error.
    const note = failure('VALIDATION_FAILED', 422, {
      errors: [{ field: 'customer_note', code: 'max_length', message: 'Too long' }],
    })
    const address = failure('VALIDATION_FAILED', 422, {
      errors: [{ field: 'address_id', code: 'required', message: 'Required' }],
    })
    assert.isFalse(sessionEnded(note))
    assert.isFalse(sessionEnded(address))
    assert.deepEqual(placeOutcomeOf(note, true), { kind: 'invalid' })
    assert.deepEqual(placeOutcomeOf(address, true), { kind: 'invalid' })
    assert.equal(quoteOutcomeOf(note, false), 'failed')
    // A 422 for the same field with a different code, or for another field, is not the guest validator's refusal.
    assert.isFalse(sessionEnded(failure('VALIDATION_FAILED', 422)))
    assert.isFalse(
      sessionEnded(
        failure('VALIDATION_FAILED', 422, {
          errors: [{ field: 'phone', code: 'unknown_field', message: 'Unknown field' }],
        })
      )
    )
    // The business answers keep their meaning on a signed-in page.
    assert.deepEqual(placeOutcomeOf(failure('OUT_OF_STOCK', 409), true), { kind: 'refused' })
    assert.deepEqual(placeOutcomeOf(failure('RATE_LIMITED', 429), true), { kind: 'rate_limited' })
  })

  test('T-UI-017 a failed quote: the verify panel, the paused panel, the wait, a gone address, the guest fields', ({
    assert,
  }) => {
    const invalid = failure('VALIDATION_FAILED', 422, {
      errors: [{ field: 'guest.phone', code: 'nepal_mobile', message: 'Bad number' }],
    })
    assert.equal(quoteOutcomeOf(failure('EMAIL_NOT_VERIFIED', 403), false), 'unverified')
    assert.equal(quoteOutcomeOf(failure('PROVIDER_UNAVAILABLE', 503), true), 'paused')
    assert.equal(quoteOutcomeOf(failure('RATE_LIMITED', 429), true), 'rate_limited')
    assert.equal(quoteOutcomeOf(failure('NOT_FOUND', 404), false), 'gone')
    assert.equal(quoteOutcomeOf(invalid, true), 'fields')
    // A signed-in customer's 422 is the saved address, not a form of fields.
    assert.equal(quoteOutcomeOf(invalid, false), 'failed')
    assert.equal(quoteOutcomeOf(failure('VALIDATION_FAILED', 422), true), 'failed')
    assert.equal(quoteOutcomeOf(failure('CART_CHANGED', 409), true), 'failed')
    assert.equal(quoteOutcomeOf(failure('INTERNAL', 500), true), 'failed')
  })

  test('T-UI-017 the field errors of a 422 go to the step that has the field', ({ assert }) => {
    const item = (field: string | null) => ({ field, code: 'x', message: field ?? 'form' })
    const errors = reviewErrorsOf(
      failure('VALIDATION_FAILED', 422, {
        errors: [
          item('customer_note'),
          item('guest.age_confirmed'),
          item('guest.name'),
          item('guest.phone'),
          item('address.ward_no'),
          item('address_id'),
          item('phone'),
          item('cart_version'),
          item(null),
        ],
      })
    )
    assert.deepEqual(
      errors.note.map((entry) => entry.field),
      ['customer_note']
    )
    assert.deepEqual(
      errors.age.map((entry) => entry.field),
      ['guest.age_confirmed']
    )
    assert.deepEqual(
      errors.delivery.map((entry) => entry.field),
      ['guest.name', 'guest.phone', 'address.ward_no', 'address_id', 'phone']
    )
    assert.deepEqual(
      errors.other.map((entry) => entry.field),
      ['cart_version', null]
    )
  })
})

test.group(
  'T-UI-017 what happens to the intent after each outcome [08 §11.4 outcomes table]',
  () => {
    const quoted = quote([shop('a', [{ id: 'l1', price: 1 }])])
    const kindOf = (
      code: string,
      status: number,
      extra: Partial<Problem> = {},
      signedIn = false
    ): SendResult => placeOutcomeOf(failure(code, status, extra), signedIn)

    // One row for each row of the table, and what the intent does on a first send and on a resend.
    const rows: { row: string; result: SendResult; first: IntentAction; resend: IntentAction }[] = [
      { row: '201, a replay too', result: { kind: 'placed' }, first: 'clear', resend: 'clear' },
      {
        row: '403 EMAIL_NOT_VERIFIED',
        result: kindOf('EMAIL_NOT_VERIFIED', 403),
        first: 'ready',
        resend: 'keep',
      },
      {
        row: '422 VALIDATION_FAILED',
        result: kindOf('VALIDATION_FAILED', 422),
        first: 'ready',
        resend: 'keep',
      },
      {
        row: '429 RATE_LIMITED',
        result: kindOf('RATE_LIMITED', 429),
        first: 'ready',
        resend: 'keep',
      },
      {
        row: '409 IDEMPOTENCY_IN_PROGRESS (after its retries)',
        result: kindOf('IDEMPOTENCY_IN_PROGRESS', 409),
        first: 'keep',
        resend: 'keep',
      },
      {
        row: '409 PRICE_CHANGED',
        result: kindOf('PRICE_CHANGED', 409, { quote: quoted }),
        first: 'clear',
        resend: 'clear',
      },
      {
        row: '409 OUT_OF_STOCK',
        result: kindOf('OUT_OF_STOCK', 409),
        first: 'clear',
        resend: 'clear',
      },
      {
        row: '409 CART_CHANGED',
        result: kindOf('CART_CHANGED', 409),
        first: 'clear',
        resend: 'clear',
      },
      {
        row: '422 DELIVERY_NOT_AVAILABLE',
        result: kindOf('DELIVERY_NOT_AVAILABLE', 422),
        first: 'clear',
        resend: 'clear',
      },
      {
        row: '422 COD_LIMIT_EXCEEDED',
        result: kindOf('COD_LIMIT_EXCEEDED', 422),
        first: 'clear',
        resend: 'clear',
      },
      {
        row: '404 NOT_FOUND on a signed-in page, the address (address_gone)',
        result: kindOf('NOT_FOUND', 404, {}, true),
        first: 'clear',
        resend: 'clear',
      },
      {
        row: '404 NOT_FOUND on a guest page',
        result: kindOf('NOT_FOUND', 404),
        first: 'keep',
        resend: 'keep',
      },
      {
        row: '503 PROVIDER_UNAVAILABLE',
        result: kindOf('PROVIDER_UNAVAILABLE', 503),
        first: 'clear',
        resend: 'keep',
      },
      {
        row: '422 IDEMPOTENCY_KEY_REUSED',
        result: kindOf('IDEMPOTENCY_KEY_REUSED', 422),
        first: 'keep',
        resend: 'keep',
      },
      {
        row: '400 IDEMPOTENCY_KEY_REQUIRED',
        result: kindOf('IDEMPOTENCY_KEY_REQUIRED', 400),
        first: 'keep',
        resend: 'keep',
      },
      {
        row: 'another 403 on a guest page',
        result: kindOf('FORBIDDEN', 403),
        first: 'keep',
        resend: 'keep',
      },
      {
        row: '403 FORBIDDEN, the stale token, on a signed-in page (session_ended)',
        result: kindOf('FORBIDDEN', 403, {}, true),
        first: 'ready',
        resend: 'keep',
      },
      {
        row: '422 unknown_field at address_id on a signed-in page (session_ended)',
        result: kindOf(
          'VALIDATION_FAILED',
          422,
          { errors: [{ field: 'address_id', code: 'unknown_field', message: 'Unknown field' }] },
          true
        ),
        first: 'ready',
        resend: 'keep',
      },
      {
        row: '401 UNAUTHENTICATED on a signed-in page (session_ended)',
        result: kindOf('UNAUTHENTICATED', 401, {}, true),
        first: 'ready',
        resend: 'keep',
      },
      {
        row: 'session_ended as the page classifies it',
        result: { kind: 'session_ended' },
        first: 'ready',
        resend: 'keep',
      },
      { row: '5xx', result: kindOf('INTERNAL', 500), first: 'keep', resend: 'keep' },
      {
        row: 'timeout or network error',
        result: { kind: 'offline' },
        first: 'keep',
        resend: 'keep',
      },
      {
        row: 'a call that never left (one at a time, or a rate wait running)',
        result: { kind: 'not_sent' },
        first: 'ready',
        resend: 'keep',
      },
    ]

    for (const { row, result, first, resend } of rows) {
      test(`T-UI-017 ${row}: a first send is ${first}, a resend of a sent intent is ${resend}`, ({
        assert,
      }) => {
        assert.equal(intentActionFor(result, { wasSent: false }), first, `${row}, first send`)
        assert.equal(intentActionFor(result, { wasSent: true }), resend, `${row}, resend`)
      })
    }

    test('T-UI-017 a resend of a sent intent never unfreezes it, whatever it is answered', ({
      assert,
    }) => {
      const unfrozen = rows.filter((entry) => entry.resend === 'ready').map((entry) => entry.row)
      assert.deepEqual(unfrozen, [])
    })

    test('T-UI-017 only a refusal the server could not have stored after a commit clears a sent intent', ({
      assert,
    }) => {
      // The idempotent replay comes before the business checks, so these mean no earlier call committed;
      // the kill switch and the validators come before the replay, so their answers say nothing.
      const cleared = rows.filter((entry) => entry.resend === 'clear').map((entry) => entry.row)
      assert.deepEqual(cleared, [
        '201, a replay too',
        '409 PRICE_CHANGED',
        '409 OUT_OF_STOCK',
        '409 CART_CHANGED',
        '422 DELIVERY_NOT_AVAILABLE',
        '422 COD_LIMIT_EXCEEDED',
        // T-CHK-005: a retry after the address was archived answers the stored 201, not this.
        '404 NOT_FOUND on a signed-in page, the address (address_gone)',
      ])
    })
  }
)

test.group(
  'T-UI-017 finding the order after an answer was lost [08 §11.4, AC-J05-12, AC-J05-18]',
  () => {
    // The intent's first send, and the orders around it.
    const SENT = Date.parse('2026-12-01T10:00:00.000Z')
    const TOTAL = 634800
    const placedAt = (offsetMs: number) => new Date(SENT + offsetMs).toISOString()
    const order = (offsetMs = 0, total = TOTAL): PlacedOrder => ({
      number: 'DN-7Q4K2MX',
      placed_at: placedAt(offsetMs),
      grand_total: npr(total),
    })
    const intent = (sentAt: number | null = SENT, total = TOTAL) => ({
      sent_at: sentAt,
      body: { expected_grand_total_minor: total },
    })

    test('T-UI-017 the clock tolerance is 5 minutes', ({ assert }) => {
      assert.equal(CLOCK_TOLERANCE_MS, 300_000)
    })

    test('T-UI-017 an order placed after the send, for the same total, is the one asked for', ({
      assert,
    }) => {
      assert.isTrue(matchesIntent(order(1500), intent()))
      assert.isTrue(matchesIntent(order(0), intent()))
      // Placed long after the send (the check ran late) is still the order, since only a lower bound is set.
      assert.isTrue(matchesIntent(order(60 * 60 * 1000), intent()))
    })

    test('T-UI-017 the boundary is exact: 5 minutes before the send matches, one millisecond earlier does not', ({
      assert,
    }) => {
      assert.isTrue(matchesIntent(order(-CLOCK_TOLERANCE_MS), intent()))
      assert.isFalse(matchesIntent(order(-CLOCK_TOLERANCE_MS - 1), intent()))
      // An order from another device, placed while this review sat open, is not this one.
      assert.isFalse(matchesIntent(order(-60 * 60 * 1000), intent()))
    })

    test('T-UI-017 a different total is not the order asked for, however close the time', ({
      assert,
    }) => {
      assert.isFalse(matchesIntent(order(1000, TOTAL + 1), intent()))
      assert.isFalse(matchesIntent(order(1000, TOTAL - 1), intent()))
      assert.isTrue(matchesIntent(order(1000, 1), intent(SENT, 1)))
    })

    test('T-UI-017 no order, an intent that was never sent, and a time that cannot be read match nothing', ({
      assert,
    }) => {
      assert.isFalse(matchesIntent(null, intent()))
      assert.isFalse(matchesIntent(order(1000), intent(null)))
      assert.isFalse(matchesIntent({ ...order(1000), placed_at: 'soon' }, intent()))
      assert.isFalse(matchesIntent(order(1000), intent(Number.NaN)))
    })

    test('T-UI-017 an order placed since the page opened, with the same tolerance, is already placed [AC-J05-18]', ({
      assert,
    }) => {
      assert.isTrue(placedSince(order(0), SENT))
      assert.isTrue(placedSince(order(-CLOCK_TOLERANCE_MS), SENT))
      assert.isFalse(placedSince(order(-CLOCK_TOLERANCE_MS - 1), SENT))
      assert.isFalse(placedSince(null, SENT))
      assert.isFalse(placedSince(order(0), null))
      assert.isFalse(placedSince({ ...order(0), placed_at: '' }, SENT))
    })

    test('T-UI-017 the prop is read as an order only when it has a number, a time and a total in whole paisa', ({
      assert,
    }) => {
      const good = { number: 'DN-7Q4K2MX', placed_at: placedAt(0), grand_total: npr(TOTAL) }
      assert.deepEqual(placedOrderOf(good), good)
      // A member that is not part of the shape does not follow it.
      assert.deepEqual(placedOrderOf({ ...good, address: 'Thamel' }), good)
      assert.isNull(placedOrderOf(null))
      assert.isNull(placedOrderOf('DN-7Q4K2MX'))
      assert.isNull(placedOrderOf({ ...good, number: '' }))
      assert.isNull(placedOrderOf({ ...good, number: 7 }))
      assert.isNull(placedOrderOf({ ...good, placed_at: 7 }))
      assert.isNull(placedOrderOf({ ...good, grand_total: null }))
      assert.isNull(placedOrderOf({ ...good, grand_total: { amount_minor: '634800' } }))
      assert.isNull(placedOrderOf({ ...good, grand_total: { amount_minor: 12.5 } }))
      assert.isNull(placedOrderOf({ ...good, grand_total: { amount_minor: Number.NaN } }))
    })

    test('T-UI-017 the read is the order asked for when it matches and the cart has no line, and none when it does not or there is no intent [08 §11.4]', ({
      assert,
    }) => {
      const found = order(2000)
      const sent = (facts: ReturnType<typeof intent> | null = intent()) => ({
        kind: 'sent' as const,
        intent: facts,
      })
      assert.deepEqual(lookupOf(found, true, sent()), { kind: 'found', order: found })
      assert.deepEqual(lookupOf(order(2000, TOTAL + 100), true, sent()), { kind: 'none' })
      assert.deepEqual(lookupOf(null, true, sent()), { kind: 'none' })
      assert.deepEqual(lookupOf(found, true, sent(null)), { kind: 'none' })
      assert.deepEqual(lookupOf(found, true, sent(intent(null))), { kind: 'none' })
    })

    test('T-UI-017 a cart that still has lines is not the cart the order converted: the matching order is not found [08 §11.4]', ({
      assert,
    }) => {
      // Order 1 for the same total, then the same item added again and sent, its request lost
      // before the server: time and total match order 1, but the cart is not empty.
      const earlier = order(60_000)
      assert.isTrue(matchesIntent(earlier, intent()))
      assert.deepEqual(lookupOf(earlier, false, { kind: 'sent', intent: intent() }), {
        kind: 'none',
      })
      assert.deepEqual(lookupOf(earlier, true, { kind: 'sent', intent: intent() }), {
        kind: 'found',
        order: earlier,
      })
    })

    test('T-UI-017 already placed needs an order placed since the page opened and an empty cart [AC-J05-18]', ({
      assert,
    }) => {
      const placed = order(30_000)
      const opened = (since: number | null = SENT) => ({ kind: 'opened' as const, since })
      assert.deepEqual(lookupOf(placed, true, opened()), { kind: 'already', order: placed })
      // The tolerance of 5 minutes before the page opened still counts, and one millisecond more does not.
      assert.equal(lookupOf(order(-CLOCK_TOLERANCE_MS), true, opened()).kind, 'already')
      assert.equal(lookupOf(order(-CLOCK_TOLERANCE_MS - 1), true, opened()).kind, 'none')
      // A quantity changed in another tab, within 5 minutes of an earlier order: lines remain.
      assert.deepEqual(lookupOf(placed, false, opened()), { kind: 'none' })
      assert.deepEqual(lookupOf(null, true, opened()), { kind: 'none' })
      assert.deepEqual(lookupOf(placed, true, opened(null)), { kind: 'none' })
    })

    test('T-UI-017 a quote refused for an empty cart finds the order that took the cart, whenever it was placed, as a reload of the page does [AC-J05-12]', ({
      assert,
    }) => {
      // A tab opened long after the order, or left open for an hour before it is used again.
      const hourAgo = order(-60 * 60 * 1000)
      assert.equal(lookupOf(hourAgo, true, { kind: 'opened', since: SENT }).kind, 'none')
      assert.deepEqual(lookupOf(hourAgo, true, { kind: 'converted' }), {
        kind: 'found',
        order: hourAgo,
      })
      // Lines in the cart, or no order: the refusal is what it says.
      assert.deepEqual(lookupOf(hourAgo, false, { kind: 'converted' }), { kind: 'none' })
      assert.deepEqual(lookupOf(null, true, { kind: 'converted' }), { kind: 'none' })
    })

    test('T-UI-017 only a reloaded cart with item_count 0 has no line; anything unreadable has', ({
      assert,
    }) => {
      assert.isTrue(cartHasNoLines({ item_count: 0, shops: [] }))
      assert.isFalse(cartHasNoLines({ item_count: 3 }))
      assert.isFalse(cartHasNoLines({ item_count: '0' }))
      assert.isFalse(cartHasNoLines({}))
      assert.isFalse(cartHasNoLines(null))
      assert.isFalse(cartHasNoLines(undefined))
      assert.isFalse(cartHasNoLines(0))
    })

    test('T-UI-017 the panel waits while offline and shows the two ends as they are', ({
      assert,
    }) => {
      assert.equal(checkPhase('checking', true), 'checking')
      assert.equal(checkPhase('checking', false), 'offline')
      assert.equal(checkPhase('none', false), 'none')
      assert.equal(checkPhase('failed', false), 'failed')
      assert.equal(checkPhase('none', true), 'none')
    })
  }
)

test.group(
  "T-UI-017 a guest's expired session: one refresh, one retry [07 §3.3, 08 §7.1, 06 §7]",
  () => {
    // The stale-token answer, as a thrown error the guard is told to recognise.
    class Stale extends Error {}
    class Other extends Error {}
    const isStale = (error: unknown) => error instanceof Stale

    // A call that fails with each of `outcomes` in turn (an Error) or answers (anything else).
    function calls(...outcomes: unknown[]) {
      const sent: number[] = []
      const send = async () => {
        const outcome = outcomes[sent.length]
        sent.push(sent.length + 1)
        if (outcome instanceof Error) throw outcome
        return outcome
      }
      return { send, sent }
    }

    test('T-UI-017 a call that works is sent once and asks for no refresh', async ({ assert }) => {
      const { send, sent } = calls('answer')
      let refreshes = 0
      const refresh = async () => {
        refreshes += 1
        return true
      }
      assert.equal(await retryAfterRefresh(send, { isStale, refresh })(), 'answer')
      assert.lengthOf(sent, 1)
      assert.equal(refreshes, 0)
    })

    test('T-UI-017 the stale-token answer refreshes once and sends the same call again, whose answer is the result', async ({
      assert,
    }) => {
      const { send, sent } = calls(new Stale(), 'second')
      let refreshes = 0
      const refresh = async () => {
        refreshes += 1
        return true
      }
      assert.equal(await retryAfterRefresh(send, { isStale, refresh })(), 'second')
      assert.lengthOf(sent, 2)
      assert.equal(refreshes, 1)
    })

    test('T-UI-017 an error that is not the stale token is not retried and asks for no refresh', async ({
      assert,
    }) => {
      const other = new Other()
      const { send, sent } = calls(other, 'never')
      let refreshes = 0
      const refresh = async () => {
        refreshes += 1
        return true
      }
      const caught = await retryAfterRefresh(send, { isStale, refresh })().then(
        () => null,
        (error: unknown) => error
      )
      assert.strictEqual(caught, other)
      assert.lengthOf(sent, 1)
      assert.equal(refreshes, 0)
    })

    test('T-UI-017 a refresh that fails gives the first error back and sends nothing more', async ({
      assert,
    }) => {
      const first = new Stale()
      const { send, sent } = calls(first, 'never')
      const guarded = retryAfterRefresh(send, { isStale, refresh: async () => false })
      const caught = await guarded().then(
        () => null,
        (error: unknown) => error
      )
      assert.strictEqual(caught, first)
      assert.lengthOf(sent, 1)
    })

    test("T-UI-017 a second failure is the retry's own, and it is not retried again", async ({
      assert,
    }) => {
      const second = new Stale()
      const { send, sent } = calls(new Stale(), second, 'never')
      let refreshes = 0
      const refresh = async () => {
        refreshes += 1
        return true
      }
      const caught = await retryAfterRefresh(send, { isStale, refresh })().then(
        () => null,
        (error: unknown) => error
      )
      assert.strictEqual(caught, second)
      assert.lengthOf(sent, 2)
      assert.equal(refreshes, 1)
    })

    test('T-UI-017 one refresh serves the whole call, though the guard runs again (IDEMPOTENCY_IN_PROGRESS)', async ({
      assert,
    }) => {
      const { send, sent } = calls(new Stale(), new Stale(), new Stale())
      let refreshes = 0
      const refresh = async () => {
        refreshes += 1
        return true
      }
      const guarded = retryAfterRefresh(send, { isStale, refresh })
      // The first run refreshes and fails again; a later run of the same guard fails the same way
      // and asks for no second refresh.
      await guarded().catch(() => null)
      await guarded().catch(() => null)
      assert.equal(refreshes, 1)
      assert.lengthOf(sent, 3)
    })
  }
)

test.group(
  "T-UI-017 a signed-in customer's 403: only a session that ended is the end of it [07 §3.3, 08 §7.1]",
  () => {
    class Stale extends Error {}
    class Other extends Error {}
    const isStale = (error: unknown) => error instanceof Stale

    function calls(...outcomes: unknown[]) {
      const sent: number[] = []
      const send = async () => {
        const outcome = outcomes[sent.length]
        sent.push(sent.length + 1)
        if (outcome instanceof Error) throw outcome
        return outcome
      }
      return { send, sent }
    }

    // The `account` prop as the page serves it (`checkoutAccountJson`).
    const ACCOUNT = { email_verified: true, has_phone: true }

    // A reload of `account` that answers `account`, and counts how often it was asked.
    function reload(account: unknown) {
      const state = { asked: 0 }
      return {
        state,
        reloadAccount: async () => {
          state.asked += 1
          return account
        },
      }
    }

    test('T-UI-017 an account still there is an account, signed-in or not verified; nothing else is', ({
      assert,
    }) => {
      assert.isTrue(accountStillSignedIn(ACCOUNT))
      assert.isTrue(accountStillSignedIn({ email_verified: false, has_phone: false }))
      assert.isFalse(accountStillSignedIn(null))
      assert.isFalse(accountStillSignedIn(undefined))
      assert.isFalse(accountStillSignedIn({}))
      assert.isFalse(accountStillSignedIn({ has_phone: true }))
      assert.isFalse(accountStillSignedIn({ email_verified: 'yes' }))
      assert.isFalse(accountStillSignedIn('account'))
      assert.isFalse(accountStillSignedIn(false))
    })

    test('T-UI-017 a stale token while the account is still there: one reload of account, the same call again, its answer is the result', async ({
      assert,
    }) => {
      const { send, sent } = calls(new Stale(), 'second')
      const { state, reloadAccount } = reload(ACCOUNT)
      assert.equal(await retryIfSessionLives(send, { isStale, reloadAccount })(), 'second')
      assert.lengthOf(sent, 2)
      assert.equal(state.asked, 1)
    })

    test('T-UI-017 a stale token and no account: the session ended, the 403 stands and nothing is sent again', async ({
      assert,
    }) => {
      const first = new Stale()
      const { send, sent } = calls(first, 'never')
      const { state, reloadAccount } = reload(null)
      const caught = await retryIfSessionLives(send, { isStale, reloadAccount })().then(
        () => null,
        (error: unknown) => error
      )
      assert.strictEqual(caught, first)
      assert.lengthOf(sent, 1)
      assert.equal(state.asked, 1)
    })

    test('T-UI-017 a reload that could not be made leaves the 403 standing, as no account does', async ({
      assert,
    }) => {
      const first = new Stale()
      const { send, sent } = calls(first, 'never')
      // `reloadAccount` answers undefined when the network, a 5xx or a redirect away ended the reload.
      const { reloadAccount } = reload(undefined)
      const caught = await retryIfSessionLives(send, { isStale, reloadAccount })().then(
        () => null,
        (error: unknown) => error
      )
      assert.strictEqual(caught, first)
      assert.lengthOf(sent, 1)
    })

    test('T-UI-017 a call that works, or fails for another reason, asks nothing of the server', async ({
      assert,
    }) => {
      const works = calls('answer')
      const still = reload(ACCOUNT)
      assert.equal(
        await retryIfSessionLives(works.send, { isStale, reloadAccount: still.reloadAccount })(),
        'answer'
      )
      const other = new Other()
      const fails = calls(other, 'never')
      const caught = await retryIfSessionLives(fails.send, {
        isStale,
        reloadAccount: still.reloadAccount,
      })().then(
        () => null,
        (error: unknown) => error
      )
      assert.strictEqual(caught, other)
      assert.lengthOf(fails.sent, 1)
      assert.equal(still.state.asked, 0)
    })

    test("T-UI-017 a second 403 after the account was seen is the retry's own answer, and is not retried again", async ({
      assert,
    }) => {
      const second = new Stale()
      const { send, sent } = calls(new Stale(), second, 'never')
      const { state, reloadAccount } = reload(ACCOUNT)
      const caught = await retryIfSessionLives(send, { isStale, reloadAccount })().then(
        () => null,
        (error: unknown) => error
      )
      assert.strictEqual(caught, second)
      assert.lengthOf(sent, 2)
      assert.equal(state.asked, 1)
    })
  }
)
