import { test } from '@japa/runner'
import { customerDisplayName } from '#modules/messaging/domain/display_name'

/*
 * T-SHOP-017, the name the shop sees a signed-in customer by (docs/07 §5.2 rule 5; openapi
 * `ShopConversation` `customer.display_name`; chat part C2): the first word of `full_name`, a
 * space, the first grapheme of its last word and a full stop; one word as it is; no name,
 * "Customer". The HTTP cases, where the name is read from `users.full_name` and the shop sees
 * nothing else of the customer, are in tests/functional/messaging/shop_conversations.spec.ts.
 */

test.group('T-SHOP-017 customerDisplayName', () => {
  test('T-SHOP-017 the first word, a space, the last word’s initial and a full stop', ({
    assert,
  }) => {
    assert.equal(customerDisplayName('Ram Bahadur Thapa'), 'Ram T.')
    assert.equal(customerDisplayName('Sita Rai'), 'Sita R.')
    // The case is the customer's own.
    assert.equal(customerDisplayName('ram thapa'), 'ram t.')
  })

  test('T-SHOP-017 the initial is the last word’s first grapheme: a Devanagari consonant keeps its vowel sign', ({
    assert,
  }) => {
    assert.equal(customerDisplayName('राम थापा'), 'राम था.')
    assert.equal(customerDisplayName('राम बहादुर थापा'), 'राम था.')
    // An emoji, a surrogate pair, is one grapheme and is not split.
    assert.equal(customerDisplayName('Ram 😀Thapa'), 'Ram 😀.')
    // A letter with a combining accent (e + U+0301) is one grapheme.
    assert.equal(customerDisplayName('Ana élan'), 'Ana é.')
  })

  test('T-SHOP-017 a name of one word stays as it is', ({ assert }) => {
    assert.equal(customerDisplayName('Cher'), 'Cher')
    assert.equal(customerDisplayName('  Cher  '), 'Cher')
  })

  test('T-SHOP-017 extra spaces, tabs and new lines between and around the words are ignored', ({
    assert,
  }) => {
    assert.equal(customerDisplayName('  Ram   Bahadur \t Thapa \n'), 'Ram T.')
    assert.equal(customerDisplayName('Ram Thapa'), 'Ram T.')
  })

  test('T-SHOP-017 no name, an empty one or one of spaces only is "Customer"', ({ assert }) => {
    for (const name of [null, '', ' ', '  \t\n  ']) {
      assert.equal(customerDisplayName(name), 'Customer', JSON.stringify(name))
    }
  })
})
