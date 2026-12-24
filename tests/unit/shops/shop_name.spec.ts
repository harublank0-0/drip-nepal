import { test } from '@japa/runner'
import { readableName } from '#validators/support/shop_name'

/*
 * T-SHOP-028, the characters of a shop's name (01 AC-FR-SHOP-001-3; store part S4a): what a reader
 * can see, in any script, and nothing that shows nothing or turns the text around it.
 */
test.group('T-SHOP-028 readableName', () => {
  test('T-SHOP-028 {name} is a name')
    .with([
      { name: 'Kathmandu Supply' },
      { name: "D'Trends & Co. #1" },
      { name: '7-11' },
      { name: 'Caf\u00e9 Himal' },
      { name: 'श्री ट्रेन्ड्स' },
      // Devanagari with the zero-width joiner and non-joiner that shape its conjuncts.
      { name: 'र\u094D\u200Dयाल्स क\u094D\u200Cष' },
      { name: 'नेपाली 👗 फेसन' },
      // As a phone's keyboard writes them: a heart in colour, and two people joined into one.
      { name: 'Love \u2764\uFE0F Wear' },
      { name: '\u{1F469}\u200D\u{1F467} Kids' },
    ])
    .run(({ assert }, { name }) => assert.isTrue(readableName(name)))

  test('T-SHOP-028 {label} is not')
    .with([
      { label: 'zero-width spaces', name: '\u200B\u200B' },
      { label: 'a zero-width space inside', name: 'Himali\u200BWear' },
      { label: 'joiners alone', name: '\u200D\u200D' },
      { label: 'a direction override', name: 'Himali \u202Eraew' },
      { label: 'a direction isolate', name: '\u2067Himali\u2069' },
      { label: 'a blank filler', name: '\u3164\u3164' },
      { label: 'a line break', name: 'Himali\nWear' },
      { label: 'a line separator', name: 'Himali\u2028Wear' },
      { label: 'a tab', name: 'Himali\tWear' },
      { label: 'tag characters', name: 'Himali\u{E0041}' },
      { label: 'marks alone', name: '--' },
      { label: 'an emoji selector after a letter', name: 'Himali\uFE0F Wear' },
      { label: 'an emoji selector after a digit', name: '7\uFE0F Wear' },
      { label: 'a pictograph alone', name: '\u2764\uFE0F' },
    ])
    .run(({ assert }, { name }) => assert.isFalse(readableName(name)))
})
