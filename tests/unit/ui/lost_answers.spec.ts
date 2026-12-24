import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { test } from '@japa/runner'

/*
 * What a page does when an answer, or the page after it, does not come (docs/08 §7.1, §8.4), read
 * from the sources, since there is no browser suite (docs/10 §3). The rules themselves are pure
 * and tested apart: `API_RETRY` (T-UI-087), `typedSince` and `variantValuesAfterSave` (T-UI-086),
 * `retryAfterRefresh` (T-UI-017). Comments are removed before a source is read.
 */
const inertia = fileURLToPath(new URL('../../../inertia/', import.meta.url))

const read = (path: string) =>
  readFileSync(inertia + path, 'utf8')
    .replaceAll(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replaceAll(/(?<=^|[\s{(])\/\*[\s\S]*?\*\//gm, '')
    .replaceAll(/^\s*\/\/.*$/gm, '')
    .replaceAll(/\s+/g, ' ')

const count = (source: string, part: string) => source.split(part).length - 1

test.group('What a page does when an answer is lost', () => {
  test('T-UI-084 every page says that the site has a new version, and never reloads by itself', ({
    assert,
  }) => {
    assert.include(read('layouts/root_layout.tsx'), '<NewVersionNotice />')
    const notice = read('components/common/new_version_notice.tsx')
    assert.include(notice, "router.on('location'")
    assert.include(notice, 'if (!event.detail.versionChange) return')
    // The one load is the button's.
    assert.equal(count(notice, 'location.reload()'), 1)
    assert.include(notice, 'onClick={() => window.location.reload()}')
  })

  test('T-UI-085 a placed order whose page does not open is said on the checkout', ({ assert }) => {
    const checkout = read('components/checkout/checkout_screen.tsx')
    assert.include(
      checkout,
      "const sayPlaced = () => { release() setLookup({ kind: 'found', order }) return false }"
    )
    assert.include(checkout, 'onNetworkError: sayPlaced, onHttpException: sayPlaced')
  })

  test('T-UI-086 each long seller form keeps what was typed during its save', ({ assert }) => {
    for (const form of ['product_details_form', 'shop_settings_form', 'shop_shipping_form']) {
      const source = read(`components/seller/${form}.tsx`)
      assert.include(source, 'if (sent) restartAfterSave(formApi, sent, saved, TOGETHER)', form)
      assert.include(source, 'restartFrom(formApi, outcome.data.data, value)', form)
    }
    // The page's props, read after the save, may be newer still: typed members stay then too. The
    // product's forms leave that to `sectionStep` (T-UI-092).
    for (const form of ['shop_settings_form', 'shop_shipping_form']) {
      const source = read(`components/seller/${form}.tsx`)
      assert.include(source, 'restartAfterSave(formApi, saved, ', form)
    }
    const variants = read('components/seller/product_variants_form.tsx')
    assert.include(variants, 'variantValuesAfterSave(record, attributes, sent, now)')
    assert.include(variants, 'restartFrom(formApi, outcome.data.data, value)')
    const photos = read('components/seller/product_photos_form.tsx')
    assert.include(photos, 'setItems((current) => afterSave(next, current, sent))')
    // "Discard mine" waits for a "Keep my changes" on its way, as in the other forms.
    assert.include(photos, 'if (!conflict || mutation.pending) return')
  })

  test('T-UI-086 delivery details corrected while they are checked are never left behind', ({
    assert,
  }) => {
    const checkout = read('components/checkout/checkout_screen.tsx')
    // The answer is for the details as they were: nothing of it is taken when they have changed.
    assert.include(
      checkout,
      'const edited = () => !sameQuoteBody(current(), body) const stayEdited = (): QuoteAnswer => { setDeliveryFailure({ problem: null, offline: false, edited: true }) return'
    )
    assert.include(checkout, 'if (outcome.ok) { if (edited()) return stayEdited()')
    // Nor is an error about the old values put under a corrected field.
    assert.include(
      checkout,
      "case 'fields': if (mode === 'continue' && edited()) return stayEdited()"
    )
    // The next press starts clean: "Continue again" must not stand beside that press's own errors.
    assert.match(
      checkout,
      /if \(mode === 'continue'\) setDeliveryFailure\(null\) const outcome = await quoteMutation\.run\(/
    )
    assert.include(checkout, '() => guestQuoteBody(details.current())')
    assert.include(checkout, "() => ({ address_id: chosenNow.current, payment_method: 'cod' })")
    assert.include(
      read('components/checkout/guest_details_form.tsx'),
      'current: () => formApi.state.values'
    )
    assert.include(
      read('components/checkout/delivery_failure.tsx'),
      'if (failure.edited) { return ( <Alert role="alert"> <AlertDescription>{t(\'checkout.page.delivery.edited\')}</AlertDescription>'
    )
  })

  test('T-UI-017 a quote refused for an empty cart looks for the order before it says so', ({
    assert,
  }) => {
    const checkout = read('components/checkout/checkout_screen.tsx')
    assert.include(
      checkout,
      "if (problem.code === 'CART_CHANGED') { const basis: LookupBasis = mode === 'requote' ? { kind: 'opened', since: openedAt.current } : { kind: 'converted' } if (await showPlacedOrder(basis)) return { kind: 'stopped' } } fail("
    )
    // A refused order, and the review's own quotes, ask only for one placed since the page opened
    // (AC-J05-18).
    assert.include(
      checkout,
      "if (await showPlacedOrder({ kind: 'opened', since: openedAt.current })) { release() return }"
    )
  })

  test('T-UI-085 an address saved in the checkout is said while its list is read and when it does not come', ({
    assert,
  }) => {
    const checkout = read('components/checkout/checkout_screen.tsx')
    // The form goes before the list is read: a second press would save the address twice.
    assert.match(
      checkout,
      /function readAddresses\(\) \{ let read = false setAdding\(false\) setBook\('reading'\) .+? router\.reload\(/
    )
    assert.include(checkout, "onFinish: () => setBook(read ? 'read' : 'failed')")
    assert.include(checkout, 'book={book} onReadAgain={readAddresses}')
    assert.match(
      read('components/checkout/delivery_step.tsx'),
      /props\.book === 'reading'\) \{.+saved_reading.+props\.book === 'failed'\) \{.+saved_unread.+else if \(addresses\.length === 0 \|\| props\.adding\)/
    )
  })

  test('T-UI-085 a right code whose next page does not open is said, with the way there', ({
    assert,
  }) => {
    const panel = read('components/auth/mfa_panel.tsx')
    assert.include(panel, 'onNetworkError: sayPassed, onHttpException: sayPassed')
    assert.include(panel, 'if (passedTo !== null) { return (')
    assert.include(panel, 'if (passedTo !== null) passedRef.current?.focus()')
    // The code is used up: no second press sends it while the page opens.
    assert.include(panel, 'setLeaving(true) router.visit(redirectTo, {')
    assert.include(panel, 'onSubmit: async ({ value, formApi }) => { if (leaving) return')
  })

  test('T-UI-086 a courier choice made while another is saved stays, and only a settled one is "saved"', ({
    assert,
  }) => {
    const form = read('components/seller/courier_settings_form.tsx')
    assert.include(form, 'if (sent) restartAfterSave(formApi, sent, saved, TOGETHER)')
    assert.include(form, "const TOGETHER = [['fulfillment_mode', 'default_account_id']] as const")
    assert.include(form, 'if (settled) onSaved()')
    assert.include(form, 'if (mutation.pending || reloading || mutation.retryIn > 0) return')
    // Mounted per version, the form lost what was chosen during a save.
    assert.notInclude(read('pages/seller/shipping.tsx'), 'key={logistics')
  })

  test('T-UI-086 a set of the delivery settings changed before a 412 came is not put back', ({
    assert,
  }) => {
    const form = read('components/seller/shop_shipping_form.tsx')
    assert.include(form, 'const since = typedSince(value, formApi.state.values, TOGETHER)')
    assert.include(form, "if (!body.coverage && !since.includes('districts'))")
    assert.include(form, "if (!body.rates && !since.includes('rates'))")
  })

  test('T-UI-086 the profile compares with what was last saved, not with what the page opened with', ({
    assert,
  }) => {
    const form = read('components/account/profile_form.tsx')
    assert.include(form, 'changedMembers(value, saved)')
    // Until the read that follows this very save: an older save's read may land after it.
    assert.include(form, 'const saved = answered ?? account')
    assert.include(form, 'setAnswered(now)')
    assert.include(
      form,
      'onSuccess: () => setAnswered((current) => (current === now ? null : current))'
    )
    // Reads run side by side: the older one is stopped, or it could land last and win.
    assert.match(
      form,
      /reading\.current\?\.cancel\(\) router\.reload\(\{ onCancelToken: \(token\) => \{ reading\.current = token \}/
    )
  })

  test('T-UI-042 the archive dialog keeps the words it opened with while it closes', ({
    assert,
  }) => {
    const editor = read('pages/seller/product_edit.tsx')
    assert.include(editor, 'setArchiveFrom(newest.status) setArchiveOpen(true)')
    assert.include(editor, 'status={archiveFrom} open={archiveOpen}')
    const list = read('components/seller/product_row_moves.tsx')
    assert.include(list, 'status={archiving.status} open={archiveOpen}')
  })

  test('T-UI-094 a list of addresses is read again when its form is left without a save', ({
    assert,
  }) => {
    assert.match(
      read('components/seller/pickup_addresses.tsx'),
      /onCancel=\{\(\) => \{ reloadQuietly\(\['pickup_addresses'\]\) backToList\(null,/
    )
    assert.match(
      read('components/account/address_book.tsx'),
      /onCancel=\{\(\) => \{ reloadQuietly\(\['addresses'\]\) backToList\(null,/
    )
    assert.match(
      read('components/checkout/checkout_screen.tsx'),
      /onAddCancel=\{\(\) => \{ reloadQuietly\(\['addresses'\]\) setAdding\(false\)/
    )
    // Nobody asked for the read: a failed one must not put the error page over the form.
    assert.include(
      read('lib/reload_quietly.ts'),
      'router.reload({ only, onHttpException: () => false, onNetworkError: () => false })'
    )
  })

  test('T-UI-087 the page client takes its retries from `API_RETRY`', ({ assert }) => {
    assert.include(read('client.ts'), 'retry: API_RETRY')
  })

  test('T-UI-088 a new product keeps its key, so a second press opens the same draft', ({
    assert,
  }) => {
    const source = read('components/seller/product_details_form.tsx')
    assert.include(source, 'intentKey.for(body)')
    assert.notInclude(source, 'intentKey.reset()')
  })

  test('T-UI-089 every cart write of a guest goes out again with a fresh token', ({ assert }) => {
    const add = read('components/catalog/add_to_cart.tsx')
    const cart = read('components/cart/cart_screen.tsx')
    const guarded = (source: string) =>
      source.match(/mutation\.run\( ?retryForGuest\(guest, /g) ?? []
    assert.lengthOf(guarded(add), 1)
    assert.lengthOf(guarded(cart), 4)
    // None goes out any other way.
    assert.equal(count(add, 'mutation.run('), 1)
    assert.equal(count(cart, 'mutation.run('), 4)
  })

  test('T-UI-089 a signed-out form goes out again with a fresh token, and keeps what was typed', ({
    assert,
  }) => {
    const forms = {
      'auth/log_in_form': 'logIn',
      'auth/sign_up_form': 'signUp',
      'auth/forgot_password_form': 'requestPasswordReset',
      'track/track_order_form': 'lookupOrder',
    }
    for (const [form, operation] of Object.entries(forms)) {
      const source = read(`components/${form}.tsx`)
      assert.match(
        source,
        new RegExp(
          `mutation\\.run\\( ?retryForGuest\\(true, \\(\\) => client\\.request\\('${operation}'`
        ),
        form
      )
      assert.equal(count(source, 'mutation.run('), 1, form)
    }
  })

  test('T-UI-089 the cancel dialog sends a guest’s cancel by `cancelAsGuest`, a customer’s as it is', ({
    assert,
  }) => {
    const dialog = read('components/track/cancel_dialog.tsx')
    assert.include(dialog, "client.request('lookupOrder', {")
    assert.include(dialog, 'guest ? cancelAsGuest(send, { problemOf, lookUp }) : send')
  })

  test('T-UI-085 a sign-up or a new password whose next page does not open is said on the page', ({
    assert,
  }) => {
    const signUp = read('components/auth/sign_up_form.tsx')
    assert.match(signUp, /setSentTo\(masked\) router\.push\(/)
    assert.include(signUp, 'if (sentTo !== null) return')
    const reset = read('components/auth/reset_password_panel.tsx')
    assert.match(reset, /setChanged\(true\) router\.replace\(/)
    assert.include(reset, 'if (!tokenValue || changed) return')
  })

  test('T-UI-086 a phone number typed while the profile is saved stays in its field', ({
    assert,
  }) => {
    assert.include(
      read('components/account/profile_form.tsx'),
      "if (formApi.getFieldValue('phone') === value.phone) formApi.setFieldValue('phone', '')"
    )
  })

  test('T-UI-090 an adjustment whose answer was lost keeps its key for the next dialog', ({
    assert,
  }) => {
    const dialogs = read('components/seller/stock_dialogs.tsx')
    assert.include(dialogs, 'useIntentKey<AdjustIntent>(intent)')
    assert.include(dialogs, 'intentKey.for({ variant: variant.variant_id, seen, body })')
    assert.include(dialogs, 'const [seen] = useState(variant.on_hand)')
    // A saved change is over: the same one again is a second one.
    assert.include(dialogs, 'if (outcome.ok) { intentKey.reset() onSaved(')
    for (const page of ['components/seller/stock_row_actions', 'pages/seller/stock_history']) {
      const source = read(`${page}.tsx`)
      // Let go when the number was read again (`adjustmentRead`), or by any saved change.
      assert.match(source, /const adjustingRef = useHeldAdjustment\( ?open,/, page)
      assert.include(source, 'adjustingRef.current = null', page)
      assert.include(source, 'intent={adjustingRef}', page)
    }
  })
})
