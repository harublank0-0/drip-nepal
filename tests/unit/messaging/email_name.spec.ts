import { test } from '@japa/runner'
import { guestNameInEmail } from '#modules/messaging/domain/email_name'

/*
 * T-NOT-007 (the names), `guestNameInEmail` of app/modules/messaging/domain/email_name.ts (docs/07
 * §5.2 rule 6; docs/06 §13.8 "Reply emails"; chat part C4): how a name that a guest typed may
 * appear in the shop's email, as it is or as null, which the email prints as "A guest".
 * - a name that is not a link, an address or a number, in Latin or Devanagari, with the dots of
 *   initials, digits of fewer than seven, apostrophes and markup, stays as typed;
 * - a link, an address or a phone number gives null in each of the ways a reader or a mail program
 *   may see it: with a scheme or without, with full-width or ideographic characters, with the
 *   digits of another script, with separators, and with invisible characters put into it to hide it;
 * - invisible and blank characters are cleaned: control characters and every kind of space become
 *   one space, zero-width spaces and the bidirectional marks and overrides are dropped (an
 *   override could reorder the line around the name), the joiners that Devanagari conjuncts need
 *   stay, and a name with no letter or digit left gives null.
 */

test.group('T-NOT-007 a name that is no link, address or number stays as typed', () => {
  test('T-NOT-007 {name} stays')
    .with([
      { name: 'Sita Shrestha' },
      { name: 'S.K. Rai' },
      { name: 'A.B. Rai' },
      { name: 'Dr. Sita Rai' },
      { name: 'Ramesh K.C.' },
      { name: "Bob O'Neil" },
      { name: 'Ram, Sita & Co' },
      { name: 'सीता श्रेष्ठ' },
      { name: 'डा. राम थापा' },
      { name: 'राम.' },
      { name: 'Sita 2' },
      // Fewer than seven digits, in either script, are no phone number.
      { name: 'Sita 123456' },
      { name: 'सीता १२३४५६' },
      { name: 'Room 4567' },
      { name: '<b>Sita</b>' },
      { name: 'Sita...' },
    ])
    .run(({ assert }, { name }) => {
      assert.equal(guestNameInEmail(name), name)
    })
})

test.group('T-NOT-007 a link, an address or a number gives null', () => {
  test('T-NOT-007 {name} gives null')
    .with([
      // A link, with a scheme, a path, a subdomain or nothing but a domain.
      { name: 'evil.com' },
      { name: 'www.evil.com' },
      { name: 'http://evil.com' },
      { name: 'https://evil.com/win' },
      { name: 'ftp://evil.com' },
      { name: 'evil.com/win-a-prize' },
      { name: 'bit.ly/x' },
      { name: 'Sita evil.com' },
      { name: 'sub.evil.co.uk' },
      { name: 'xn--evil.com' },
      { name: 'EVIL.COM' },
      { name: 'javascript:alert(1)' },
      { name: 'mailto:sita' },
      { name: 'tel:9841234567' },
      // Full-width and ideographic characters that an address bar reads as plain ones.
      { name: 'ｅｖｉｌ．ｃｏｍ' },
      { name: 'evil。com' },
      { name: 'evil｡com' },
      // A domain in Devanagari, and a dot between two words typed without a space.
      { name: 'राम.कुमार' },
      // An address.
      { name: 'a@b.co' },
      { name: 'sita@example.com' },
      { name: 'Sita <sita@example>' },
      { name: 'sita＠example' },
      // A phone number, as it is written in Nepal and elsewhere.
      { name: '9841234567' },
      { name: '+977 9841234567' },
      { name: '+977-984-123-4567' },
      { name: '(984) 123 4567' },
      { name: '984 123 4567' },
      { name: '9841 234 567' },
      { name: '01-4123456' },
      { name: 'Sita 9841234567' },
      { name: '192.168.1.1' },
      // The same in the digits of other scripts, full-width digits too.
      { name: '९८४१२३४५६७' },
      { name: '+९७७ ९८४१२३४५६७' },
      { name: '९८४१-२३४५६७' },
      { name: '９８４１２３４５６７' },
    ])
    .run(({ assert }, { name }) => {
      assert.isNull(guestNameInEmail(name))
    })

  test('T-NOT-007 invisible characters put into a link, an address or a number do not hide it', ({
    assert,
  }) => {
    const ZWSP = '\u200B'
    const ZWJ = '\u200D'
    const ZWNJ = '\u200C'
    const SHY = '\u00AD'
    const WORD_JOINER = '\u2060'
    const BOM = '\uFEFF'
    const RLO = '\u202E'
    for (const name of [
      `evil${ZWSP}.com`,
      `evil${ZWJ}.com`,
      `evil${ZWNJ}.${ZWJ}com`,
      `ev${SHY}il.com`,
      `evil.${WORD_JOINER}com`,
      `${BOM}evil.com`,
      `${RLO}moc.live`,
      `a${ZWSP}@${ZWSP}b.co`,
      `98${ZWSP}41${ZWSP}234${ZWSP}567`,
      `९८${ZWJ}४१२३४५६७`,
      'ev\til.com',
      `9841\u00A0234\u2009567`,
    ]) {
      assert.isNull(guestNameInEmail(name), JSON.stringify(name))
    }
  })
})

test.group('T-NOT-007 invisible and blank characters are cleaned', () => {
  test('T-NOT-007 a name with nothing visible gives null', ({ assert }) => {
    for (const name of [
      '',
      ' ',
      '   \t\n  ',
      '\u200B',
      '\u200B\u200B\u200B',
      '\u200D',
      '\u200C\u200D',
      '\u202E',
      '\u2066\u2069',
      '\uFEFF',
      '\u00A0',
      '\u2028\u2029',
      '\u3164',
      '\uFFA0',
      '\u2800',
      '\u115F\u1160',
      '\u0000\u0007',
    ]) {
      assert.isNull(guestNameInEmail(name), JSON.stringify(name))
    }
  })

  test('T-NOT-007 control characters, line breaks and every kind of space become one space', ({
    assert,
  }) => {
    assert.equal(guestNameInEmail('Sita\nShrestha'), 'Sita Shrestha')
    assert.equal(guestNameInEmail('Sita\r\nShrestha'), 'Sita Shrestha')
    assert.equal(guestNameInEmail('Sita\tShrestha'), 'Sita Shrestha')
    assert.equal(guestNameInEmail('Sita\u00A0Shrestha'), 'Sita Shrestha')
    assert.equal(guestNameInEmail('Sita\u3000Shrestha'), 'Sita Shrestha')
    assert.equal(guestNameInEmail('Sita\u2028Shrestha'), 'Sita Shrestha')
    assert.equal(guestNameInEmail('Sita\u0007Shrestha'), 'Sita Shrestha')
    assert.equal(guestNameInEmail('  Sita    Shrestha  '), 'Sita Shrestha')
    assert.equal(guestNameInEmail('Sita \u200B Shrestha'), 'Sita Shrestha')
    // Nothing of a name is left to make a second line of a plain-text email.
    const printed = guestNameInEmail('Sita\n\nSTOP emails at\nX')
    assert.isNotNull(printed)
    assert.notMatch(printed as string, /[\n\r]/)
  })

  test('T-NOT-007 zero-width spaces, the bidirectional marks and overrides, and the soft hyphen are dropped', ({
    assert,
  }) => {
    assert.equal(guestNameInEmail('Sita\u200BShrestha'), 'SitaShrestha')
    assert.equal(guestNameInEmail('Sita\u2060Shrestha'), 'SitaShrestha')
    assert.equal(guestNameInEmail('Sita\uFEFFShrestha'), 'SitaShrestha')
    assert.equal(guestNameInEmail('Sita\u00ADShrestha'), 'SitaShrestha')
    // An override or an isolate would reorder the text around the name in a mail program.
    assert.equal(guestNameInEmail('Sita\u202Eahtserhs'), 'Sitaahtserhs')
    assert.equal(guestNameInEmail('\u202ASita\u202C \u2066Rai\u2069'), 'Sita Rai')
    assert.equal(guestNameInEmail('Sita\u200E Rai\u200F'), 'Sita Rai')
    assert.equal(guestNameInEmail('Sita\u061C Rai'), 'Sita Rai')
    // Characters of the tag block and a private-use character carry no letter either.
    assert.equal(guestNameInEmail('Sita\u{E0041}\u{E0042} Rai\uE000'), 'Sita Rai')
  })

  test('T-NOT-007 the joiners that Devanagari conjuncts need stay', ({ assert }) => {
    // "क्ष" written with a zero-width joiner and a zero-width non-joiner, as some Nepali text is.
    const conjunct = 'क्\u200Dष'
    const nonJoined = 'क्\u200Cष'
    assert.equal(guestNameInEmail(`राम ${conjunct}`), `राम ${conjunct}`)
    assert.equal(guestNameInEmail(nonJoined), nonJoined)
  })

  test('T-NOT-007 a name with no letter or digit left is null, and one with a letter or a digit is not', ({
    assert,
  }) => {
    assert.isNull(guestNameInEmail('...'))
    assert.isNull(guestNameInEmail('-'))
    assert.isNull(guestNameInEmail('\u200D.\u200D'))
    assert.equal(guestNameInEmail('A'), 'A')
    assert.equal(guestNameInEmail('7'), '7')
    assert.equal(guestNameInEmail('सी'), 'सी')
  })
})
