import { test } from '@japa/runner'
import { cleanedForEmail, nameInEmail } from '#modules/messaging/domain/email_name'

/*
 * T-NOT-007 (the names), `nameInEmail` and `cleanedForEmail` of app/modules/messaging/domain/email_name.ts
 * (docs/07 §5.2 rule 6; docs/06 §13.8 "Reply emails"; chat part C4): how a name that a stranger
 * typed, a guest's or an account's, may appear in the shop's email, as it is or as null, which the
 * email prints as "A guest" or "A customer".
 * - a name that is not a link, an address or a number, in Latin or Devanagari, with apostrophes,
 *   markup and digits of fewer than seven, stays as typed;
 * - a dot that ends an initial or a short title and has a name after it gets a space (`D.B.Thapa`
 *   is `D. B. Thapa`), so that the honest names of Nepal are not lost, and the same dot after
 *   anything else is judged as a link (`J.smith`, `x.com`, `t.me/x`, `सीता.भारत`);
 * - a link, an address or a phone number gives null in each of the ways a reader or a mail program
 *   may see it: with a scheme or without, after a Devanagari word that ends in a vowel sign, with
 *   full-width or ideographic characters, with the digits of another script, with separators, and
 *   with invisible characters put into it to hide it, the variation selectors and the combining
 *   grapheme joiner among them;
 * - invisible and blank characters are cleaned, from the name that is printed too: control
 *   characters and every kind of space become one space, zero-width spaces, the bidirectional marks
 *   and overrides (one could reorder the line around the name), the variation selectors and the
 *   tag characters are dropped, the joiners that Devanagari conjuncts need stay, and a name with no
 *   letter or digit left gives null.
 */

test.group('T-NOT-007 a name that is no link, address or number stays as typed', () => {
  test('T-NOT-007 {name} stays')
    .with([
      { name: 'Sita Shrestha' },
      { name: 'Dr. Sita Rai' },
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
      // What the page shows of an account: the first word and the last one's initial.
      { name: 'Sita S.' },
      { name: 'Customer' },
    ])
    .run(({ assert }, { name }) => {
      assert.equal(nameInEmail(name), name)
    })
})

test.group('T-NOT-007 an initial or a short title with its dot gets a space', () => {
  test('T-NOT-007 {name} is printed as {printed}')
    .with([
      { name: 'D.B.Thapa', printed: 'D. B. Thapa' },
      { name: 'S.K.Rai', printed: 'S. K. Rai' },
      { name: 'S.K. Rai', printed: 'S. K. Rai' },
      { name: 'A.B. Rai', printed: 'A. B. Rai' },
      { name: 'K.C.Sita', printed: 'K. C. Sita' },
      { name: 'Ramesh K.C.', printed: 'Ramesh K. C.' },
      { name: 'Sita D.B.Thapa', printed: 'Sita D. B. Thapa' },
      { name: 'Md.Rahim', printed: 'Md. Rahim' },
      { name: 'Dr.Rai', printed: 'Dr. Rai' },
      { name: 'M.Com', printed: 'M. Com' },
      { name: 'डा.राम', printed: 'डा. राम' },
      { name: 'डा.राम थापा', printed: 'डा. राम थापा' },
      { name: 'रा.कु.थापा', printed: 'रा. कु. थापा' },
      { name: 'श्री.राम', printed: 'श्री. राम' },
      { name: 'स्व.राम', printed: 'स्व. राम' },
      { name: 'प्रा.डा.राम', printed: 'प्रा. डा. राम' },
      { name: 'Д.Б.Иванов', printed: 'Д. Б. Иванов' },
      // With the space, no mail program makes a link of it, so even this is harmless as printed.
      { name: 'T.Me/x', printed: 'T. Me/x' },
    ])
    .run(({ assert }, { name, printed }) => {
      assert.equal(nameInEmail(name), printed)
    })

  test('T-NOT-007 a dot after anything else is judged as a link: {name}')
    .with([
      { name: 'evil.com' },
      { name: 't.me/x' },
      { name: 'x.com' },
      { name: 'J.smith' },
      { name: 'D.b.thapa' },
      { name: 'Ram.Thapa' },
      { name: 'Sita X.com' },
      { name: 'Sita evil.com' },
      { name: 'सीता.भारत' },
      { name: 'सीता.com' },
      { name: 'Dr.Evil.com' },
      // A dot that follows a dot that is no initial's ends no initial either.
      { name: 'evil.D.Thapa' },
      // Full-width dots are not the dot of an initial; the judged copy makes them plain ones.
      { name: 'Ｄ．Ｂ．Thapa' },
    ])
    .run(({ assert }, { name }) => {
      assert.isNull(nameInEmail(name))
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
      // A domain in Devanagari, after a letter or after a vowel sign.
      { name: 'राम.कुमार' },
      { name: 'सीता.com' },
      { name: 'दराजी.com/x' },
      { name: 'सीता.भारत' },
      // Any character before the dot makes it a domain's, an underscore too.
      { name: 'evil_.com' },
      { name: 'evil-.com' },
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
      assert.isNull(nameInEmail(name))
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
      // Variation selectors and the combining grapheme joiner are marks, not format characters.
      'evil\uFE0F.com',
      'evil\uFE00.com',
      'evil\u034F.com',
      'evil\u{E0100}.com',
      'evil\u180B.com',
      'सीता\uFE0F.com',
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
      assert.isNull(nameInEmail(name), JSON.stringify(name))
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
      assert.isNull(nameInEmail(name), JSON.stringify(name))
    }
  })

  test('T-NOT-007 control characters, line breaks and every kind of space become one space', ({
    assert,
  }) => {
    assert.equal(nameInEmail('Sita\nShrestha'), 'Sita Shrestha')
    assert.equal(nameInEmail('Sita\r\nShrestha'), 'Sita Shrestha')
    assert.equal(nameInEmail('Sita\tShrestha'), 'Sita Shrestha')
    assert.equal(nameInEmail('Sita\u00A0Shrestha'), 'Sita Shrestha')
    assert.equal(nameInEmail('Sita\u3000Shrestha'), 'Sita Shrestha')
    assert.equal(nameInEmail('Sita\u2028Shrestha'), 'Sita Shrestha')
    assert.equal(nameInEmail('Sita\u0007Shrestha'), 'Sita Shrestha')
    assert.equal(nameInEmail('  Sita    Shrestha  '), 'Sita Shrestha')
    assert.equal(nameInEmail('Sita \u200B Shrestha'), 'Sita Shrestha')
    // Nothing of a name is left to make a second line of a plain-text email.
    const printed = nameInEmail('Sita\n\nSTOP emails at\nX')
    assert.isNotNull(printed)
    assert.notMatch(printed as string, /[\n\r]/)
  })

  test('T-NOT-007 zero-width spaces, the bidirectional marks and overrides, and the soft hyphen are dropped', ({
    assert,
  }) => {
    assert.equal(nameInEmail('Sita\u200BShrestha'), 'SitaShrestha')
    assert.equal(nameInEmail('Sita\u2060Shrestha'), 'SitaShrestha')
    assert.equal(nameInEmail('Sita\uFEFFShrestha'), 'SitaShrestha')
    assert.equal(nameInEmail('Sita\u00ADShrestha'), 'SitaShrestha')
    // An override or an isolate would reorder the text around the name in a mail program.
    assert.equal(nameInEmail('Sita\u202Eahtserhs'), 'Sitaahtserhs')
    assert.equal(nameInEmail('\u202ASita\u202C \u2066Rai\u2069'), 'Sita Rai')
    assert.equal(nameInEmail('Sita\u200E Rai\u200F'), 'Sita Rai')
    assert.equal(nameInEmail('Sita\u061C Rai'), 'Sita Rai')
    // Characters of the tag block and a private-use character carry no letter either.
    assert.equal(nameInEmail('Sita\u{E0041}\u{E0042} Rai\uE000'), 'Sita Rai')
  })

  test('T-NOT-007 the printed name loses the variation selectors, the combining grapheme joiner and the tag characters too, not only the judged copy', ({
    assert,
  }) => {
    assert.equal(nameInEmail('Sita\uFE0F Rai'), 'Sita Rai')
    assert.equal(nameInEmail('Sita\uFE00Rai'), 'SitaRai')
    assert.equal(nameInEmail('Sita\u034FRai'), 'SitaRai')
    assert.equal(nameInEmail('Sita\u{E0100}Rai'), 'SitaRai')
    assert.equal(nameInEmail('Sita\u180BRai'), 'SitaRai')
    assert.equal(nameInEmail('सीता\uFE0F श्रेष्ठ'), 'सीता श्रेष्ठ')
    // Nothing of them is left to carry a link either: with them dropped the dot is the domain's.
    assert.isNull(nameInEmail('सीता\uFE0F.com'))
  })

  test('T-NOT-007 the joiners that Devanagari conjuncts need stay', ({ assert }) => {
    // "क्ष" written with a zero-width joiner and a zero-width non-joiner, as some Nepali text is.
    const conjunct = 'क्\u200Dष'
    const nonJoined = 'क्\u200Cष'
    assert.equal(nameInEmail(`राम ${conjunct}`), `राम ${conjunct}`)
    assert.equal(nameInEmail(nonJoined), nonJoined)
  })

  test('T-NOT-007 a name with no letter or digit left is null, and one with a letter or a digit is not', ({
    assert,
  }) => {
    assert.isNull(nameInEmail('...'))
    assert.isNull(nameInEmail('-'))
    assert.isNull(nameInEmail('\u200D.\u200D'))
    assert.equal(nameInEmail('A'), 'A')
    assert.equal(nameInEmail('7'), '7')
    assert.equal(nameInEmail('सी'), 'सी')
  })
})

test.group('T-NOT-007 a title or a shop’s name is cleaned and not judged', () => {
  test('T-NOT-007 line breaks, control characters, direction marks and invisible characters are dropped from a title and a shop’s name', ({
    assert,
  }) => {
    assert.equal(cleanedForEmail('Linen\n\nkurta\u202E'), 'Linen kurta')
    assert.equal(cleanedForEmail('  Thulo \u200B Pasal\r\n'), 'Thulo Pasal')
    assert.equal(cleanedForEmail('Kurta\u0007\u2028suruwal\uFE0F'), 'Kurta suruwal')
    assert.equal(cleanedForEmail('\u2066Linen\u2069 kurta'), 'Linen kurta')
    // The joiners of a Devanagari word stay.
    assert.equal(cleanedForEmail('क्\u200Dष कुर्ता'), 'क्\u200Dष कुर्ता')
  })

  test('T-NOT-007 a title or a shop’s name that holds a dot, an address or a number is its owner’s and stays, with no space put in', ({
    assert,
  }) => {
    for (const title of ['Shop.com', 'D.B.Thapa kurta', 'Kurta 9841234567', 'a@b.co']) {
      assert.equal(cleanedForEmail(title), title)
    }
  })
})
