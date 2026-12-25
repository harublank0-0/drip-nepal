import { test } from '@japa/runner'
import { InvariantViolation } from '#exceptions/programming_errors'
import { EMAIL_TEMPLATES, type EmailTemplate } from '#modules/notifications/domain/email_templates'
import { renderEmail, type EmailValues } from '#modules/notifications/internal/render_email'

/*
 * T-SEC-014, the email-template render case (docs/07 TM-11, docs/09 §11.2):
 * every template, rendered with a value that holds markup, escapes it in the
 * HTML part and prints it unchanged in the plain-text part, which is a
 * text-only template and not stripped HTML (AC-FR-NOT-001-3). Every word
 * comes from the `emails` catalog, so no key is left unrendered. The two order
 * emails (R1-S part 4f-iii) take their values from the lines of an order, so
 * each of those gets a shop, a line and a district that hold markup, and the
 * customer's its tracking link too (R1-S part 5b); so do the customer's emails of
 * a shop order's acceptance and rejection (part 6b-i). The grep
 * half is tests/unit/scripts/check_email_templates.spec.ts.
 *
 * The chat code's email (T-SEC-047, chat part C3) is rendered here with a code that holds markup; what
 * it says, and that its subject does not hold the code, is tests/functional/notifications/chat_code_email.spec.ts.
 *
 * The two reply emails of chat (`chat.reply_waiting.customer` and `chat.messages_waiting.shop`, T-SEC-014
 * and T-NOT-007, chat part C4) are rendered with a shop name, a product's title, a typed name and
 * both links that hold markup or an apostrophe, in each of the shapes the templates have: a
 * product, an order or no card, a guest's or an account's, the line that says no other email
 * follows in its two wordings, and the shop's chats of each kind, named or not, with "more".
 * What they say, from real messages, is tests/functional/notifications/chat_waiting_emails.spec.ts.
 *
 * T-UI-034, the email case of the message catalogs (docs/08 §11.8): where
 * the UI renders a missing key, an email whose subject is missing from the
 * catalog throws, so no email goes out with `emails.<name>.subject` as its
 * subject.
 */

const MARKUP = `https://example.test/?a="><script>alert(1)</script>&b='1'`

// A line of an order whose every printed member holds markup.
const MARKUP_LINE = {
  title: MARKUP,
  variantLabel: MARKUP,
  quantity: 2,
  lineTotal: 'Rs 2,598',
}

// What the templates print besides a link, which the account emails take.
const ORDER_VALUES: Partial<Record<EmailTemplate, EmailValues>> = {
  // A guest's chat code (chat part C3): no link, only the code and how long it works.
  'chat.code': { code: MARKUP, minutes: 10 },
  // Chat's reply emails (chat part C4): a guest's customer email about a product, the last it may get.
  'chat.reply_waiting.customer': {
    shop: MARKUP,
    about: 'product',
    productTitle: MARKUP,
    link: MARKUP,
    stopLink: MARKUP,
    days: 7,
    guest: 1,
    last: 'guest',
  },
  // The shop's email: a named guest's chat about a product, an account's about an order, a guest
  // and an account whose names were refused, with more waiting than listed.
  'chat.messages_waiting.shop': {
    shop: MARKUP,
    count: 5,
    chats: [
      { kind: 'product', name: MARKUP, guest: 1, title: MARKUP },
      { kind: 'order', name: MARKUP, guest: 0, number: MARKUP },
      { kind: 'none', name: '', guest: 1 },
      { kind: 'none', name: '', guest: 0 },
    ],
    more: 1,
    link: MARKUP,
    stopLink: MARKUP,
  },
  'order.placed.customer': {
    number: 'DN-ABC1234',
    trackUrl: MARKUP,
    // A guest's order, so the sentence on the link's expiry renders too.
    trackDays: 90,
    grandTotal: 'Rs 3,997',
    district: MARKUP,
    support_email: MARKUP,
    support_phone: MARKUP,
    shopOrders: [
      {
        number: 'DN-ABC1234-1',
        shopName: MARKUP,
        lines: [MARKUP_LINE],
        deliveryFee: 'Rs 100',
        total: 'Rs 3,997',
        estMinDays: 0,
        estMaxDays: 1,
      },
    ],
  },
  'shop_order.placed.shop': {
    number: 'DN-ABC1234-1',
    shopName: MARKUP,
    lines: [MARKUP_LINE],
    total: 'Rs 3,997',
    district: MARKUP,
    link: MARKUP,
  },
  // The shop's notice of a customer's cancellation (01 AC-FR-ORD-002-2).
  'shop_order.cancelled.shop': { number: 'DN-ABC1234-1', shopName: MARKUP, link: MARKUP },
  'shop_order.cancellation_requested.shop': {
    number: 'DN-ABC1234-1',
    shopName: MARKUP,
    link: MARKUP,
  },
  // The shop's notices of what a courier did (05 §6.3).
  'shop_order.booking_failed.shop': {
    number: 'DN-ABC1234-1',
    shopName: MARKUP,
    reason: 'invalid_phone',
    link: MARKUP,
  },
  'shop_order.parcel_returned.shop': { number: 'DN-ABC1234-1', shopName: MARKUP, link: MARKUP },
  // The shop's COD-outcome reminders (R1-S part 6e-ii).
  'shop_order.record_cash_reminder.shop': {
    number: 'DN-ABC1234-1',
    shopName: MARKUP,
    total: 'Rs 3,997',
    date: '1 Jan 2027, 12:00 am',
    link: MARKUP,
  },
  'shop_order.record_delivery_reminder.shop': {
    number: 'DN-ABC1234-1',
    shopName: MARKUP,
    total: 'Rs 3,997',
    date: '1 Jan 2027, 12:00 am',
    link: MARKUP,
  },
  // The customer's emails of one shop order's decision (R1-S part 6b-i): a guest's order, so the
  // sentence on the link's expiry renders too.
  'shop_order.accepted.customer': {
    number: 'DN-ABC1234-1',
    orderNumber: 'DN-ABC1234',
    shopName: MARKUP,
    lines: [MARKUP_LINE],
    total: 'Rs 3,997',
    trackUrl: MARKUP,
    trackUntil: '1 Jan 2027, 12:00 am',
    district: MARKUP,
    support_email: MARKUP,
    support_phone: MARKUP,
  },
  'shop_order.rejected.customer': {
    number: 'DN-ABC1234-1',
    orderNumber: 'DN-ABC1234',
    shopName: MARKUP,
    lines: [MARKUP_LINE],
    total: 'Rs 3,997',
    reason: 'out_of_stock',
    trackUrl: MARKUP,
    trackUntil: '1 Jan 2027, 12:00 am',
    district: MARKUP,
    support_email: MARKUP,
    support_phone: MARKUP,
  },
  'shop_order.items_rejected.customer': {
    number: 'DN-ABC1234-1',
    orderNumber: 'DN-ABC1234',
    shopName: MARKUP,
    rejectedLines: [MARKUP_LINE],
    lines: [MARKUP_LINE],
    total: 'Rs 3,997',
    reason: 'out_of_stock',
    trackUrl: MARKUP,
    trackUntil: '1 Jan 2027, 12:00 am',
    district: MARKUP,
    support_email: MARKUP,
    support_phone: MARKUP,
  },
  // The customer's emails of a parcel's steps, a cancellation and the cash (R1-S part 6d-iii),
  // each with every value it may print, so a branch that prints one raw would show.
  ...Object.fromEntries(
    (
      [
        'shipment.shipped.customer',
        'shipment.tracking_updated.customer',
        'shipment.delivered.customer',
        'shipment.delivery_failed.customer',
        'shipment.reattempt.customer',
        'shipment.returning.customer',
        'shop_order.cancelled.customer',
        'shop_order.cancellation_declined.customer',
        'payment.cod_collected.customer',
      ] as const
    ).map((template) => [
      template,
      {
        number: 'DN-ABC1234-1',
        orderNumber: 'DN-ABC1234',
        shopName: MARKUP,
        lines: [MARKUP_LINE],
        total: 'Rs 3,997',
        trackUrl: MARKUP,
        trackUntil: '1 Jan 2027, 12:00 am',
        district: MARKUP,
        support_email: MARKUP,
        support_phone: MARKUP,
        courierName: MARKUP,
        trackingNumber: MARKUP,
        trackingLink: MARKUP,
        returnUntil: '8 Jan 2027, 12:00 am',
        failureReason: 'refused',
        cancelReason: 'undeliverable',
        amountPaid: 'Rs 3,997',
        cashDue: 'Rs 3,997',
      },
    ])
  ),
}

// A text part has an apostrophe that Edge's escaping would have turned into `&#x27;`.
const APOSTROPHES: Partial<Record<EmailTemplate, string>> = {
  'shop_order.placed.shop': "customer's",
  'shop_order.rejected.customer': "shop's",
  'shop_order.items_rejected.customer': "shop's",
  'shop_order.record_cash_reminder.shop': "can't",
  'shop_order.record_delivery_reminder.shop': "can't",
  'shop_order.cancelled.shop': "there's",
  'shop_order.cancellation_requested.shop': "Don't",
  'shop_order.cancellation_declined.customer': "couldn't",
  'shop_order.booking_failed.shop': "isn't",
  'shop_order.parcel_returned.shop': "can't",
  // "We don't put messages in emails." and "Messages aren't put in emails." are always printed.
  'chat.reply_waiting.customer': "don't",
  'chat.messages_waiting.shop': "aren't",
}

test.group('T-SEC-014 email templates escape HTML and keep plain text raw', () => {
  test('T-SEC-014 {template} escapes a value in the HTML part and prints it raw in the text part')
    .with(
      EMAIL_TEMPLATES.map((template) => ({
        template,
        values: ORDER_VALUES[template] ?? { link: MARKUP, minutes: 60, hours: 24 },
        apostrophe: APOSTROPHES[template] ?? "didn't",
      }))
    )
    .run(async ({ assert }, { template, values, apostrophe }) => {
      const email = await renderEmail(template, values)

      assert.notInclude(email.html, '<script>')
      assert.include(email.html, '&lt;script&gt;')

      assert.include(email.text, MARKUP)
      for (const entity of ['&lt;', '&gt;', '&quot;', '&#x27;', '&amp;']) {
        assert.notInclude(email.text, entity)
      }
      // Each email says "didn't" (the shop's, "customer's"); Edge's escaping would print didn&#x27;t.
      assert.include(email.text, apostrophe)

      assert.isAbove(email.subject.length, 0)
      for (const part of [email.subject, email.html, email.text]) {
        assert.notMatch(part, /\bemails\.[a-z_]+\.[a-z_.]+/, 'a catalog key left unrendered')
      }
    })
})

// Every shape of the two reply emails that the dataset above does not render: all values hold markup.
const REPLY_SHAPES: {
  label: string
  values: EmailValues
  includes: string[]
  excludes: string[]
}[] = [
  {
    label: 'a guest’s about an order, no last line',
    values: {
      shop: MARKUP,
      about: 'order',
      link: MARKUP,
      stopLink: MARKUP,
      days: 7,
      guest: 1,
    },
    includes: ['answered you about an order.', 'whoever has it', 'typed your address by mistake'],
    excludes: ["We won't email you again"],
  },
  {
    label: 'an account’s with no card, the last it may get',
    values: {
      shop: MARKUP,
      about: 'none',
      link: MARKUP,
      stopLink: MARKUP,
      days: 1,
      last: 'account',
    },
    includes: [
      'answered you.',
      'The link works for 1 day.',
      "We won't email you again about your chats until you confirm your email address.",
    ],
    excludes: ['whoever has it', 'typed your address by mistake', 'about this chat until you open'],
  },
]

const SHOP_SHAPES: {
  label: string
  values: EmailValues
  includes: string[]
  excludes: string[]
}[] = [
  {
    label: 'one unread chat, an order and an unnamed guest',
    values: {
      shop: MARKUP,
      count: 1,
      chats: [{ kind: 'order', name: '', guest: 1, number: 'DN-ABC1234-1' }],
      link: MARKUP,
      stopLink: MARKUP,
    },
    includes: ['1 unread chat.', 'A guest about order DN-ABC1234-1'],
    excludes: ['(guest)', ' more chat'],
  },
  {
    label: 'an unnamed account with a product',
    values: {
      shop: MARKUP,
      count: 1,
      chats: [{ kind: 'product', name: '', guest: 0, title: MARKUP }],
      link: MARKUP,
      stopLink: MARKUP,
    },
    includes: ['1 unread chat.', `A customer about ${MARKUP}`],
    excludes: ['(guest)', 'A guest'],
  },
  {
    label: 'a named guest with no card, and more waiting',
    values: {
      shop: MARKUP,
      count: 3,
      chats: [{ kind: 'none', name: MARKUP, guest: 1 }],
      more: 2,
      link: MARKUP,
      stopLink: MARKUP,
    },
    includes: ['3 unread chats.', `${MARKUP} (guest)`, 'and 2 more chats'],
    excludes: ['(guest) about'],
  },
]

test.group('T-SEC-014 the reply emails of chat in every shape', () => {
  test('T-SEC-014 {label} escapes every value in the HTML part and prints it raw in the text part')
    .with([
      ...REPLY_SHAPES.map((shape) => ({
        template: 'chat.reply_waiting.customer' as const,
        ...shape,
      })),
      ...SHOP_SHAPES.map((shape) => ({
        template: 'chat.messages_waiting.shop' as const,
        ...shape,
      })),
    ])
    .run(async ({ assert }, { template, values, includes, excludes }) => {
      const email = await renderEmail(template, values)

      assert.notInclude(email.html, '<script>')
      assert.include(email.html, '&lt;script&gt;')
      assert.include(email.text, MARKUP)
      for (const entity of ['&lt;', '&gt;', '&quot;', '&#x27;', '&amp;']) {
        assert.notInclude(email.text, entity)
      }
      for (const part of [email.subject, email.html, email.text]) {
        assert.notMatch(part, /\bemails\.[a-z_]+\.[a-z_.]+/, 'a catalog key left unrendered')
      }
      // The words, in the text part, which Edge does not escape.
      for (const wanted of includes) assert.include(email.text, wanted)
      for (const unwanted of excludes) assert.notInclude(email.text, unwanted)
    })

  test('T-SEC-014 the shop’s subject counts and the customer’s names the shop, and neither holds a typed name', async ({
    assert,
  }) => {
    const shop = await renderEmail('chat.messages_waiting.shop', SHOP_SHAPES[2].values)
    assert.equal(shop.subject, '3 unread chats in your shop')
    const one = await renderEmail('chat.messages_waiting.shop', SHOP_SHAPES[0].values)
    assert.equal(one.subject, '1 unread chat in your shop')
    const customer = await renderEmail('chat.reply_waiting.customer', REPLY_SHAPES[0].values)
    assert.equal(customer.subject, `${MARKUP} answered you on DripNepal`)
  })
})

test.group('T-UI-034 email subjects come from the catalog', () => {
  test('T-UI-034 a template whose subject is missing from the catalog throws instead of sending its key', async ({
    assert,
  }) => {
    // A name the type would refuse, as a typo in a new template would be.
    const missing = 'identity.no_such_email' as string as EmailTemplate
    await assert.rejects(
      () =>
        renderEmail(missing, {
          link: 'https://example.test/',
          minutes: 60,
          hours: 24,
        }),
      InvariantViolation
    )
  })
})
