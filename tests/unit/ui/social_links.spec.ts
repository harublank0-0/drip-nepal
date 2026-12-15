import { test } from '@japa/runner'
import { shopLinks, socialValue } from '#shared/ui/social_links'

/*
 * T-UI-070 (01 AC-FR-SHOP-003-4; product owner, 2026-12-15): a shop's social
 * links. A vendor types a handle or pastes their profile's address; only the
 * handle or number is kept, and the site builds the address, so a button never
 * leads anywhere else.
 */
test.group('T-UI-070 what a vendor may type', () => {
  test('T-UI-070 {platform}: {input} is kept as {kept}')
    .with([
      { platform: 'instagram', input: 'dripnepal', kept: 'dripnepal' },
      { platform: 'instagram', input: ' @drip.nepal_1 ', kept: 'drip.nepal_1' },
      { platform: 'instagram', input: 'https://www.instagram.com/dripnepal/', kept: 'dripnepal' },
      { platform: 'instagram', input: 'instagram.com/dripnepal?igsh=abc', kept: 'dripnepal' },
      { platform: 'tiktok', input: '@dripnepal', kept: 'dripnepal' },
      { platform: 'tiktok', input: 'https://www.tiktok.com/@drip.nepal', kept: 'drip.nepal' },
      { platform: 'facebook', input: 'dripnepal', kept: 'dripnepal' },
      { platform: 'facebook', input: 'https://m.facebook.com/dripnepal/', kept: 'dripnepal' },
      { platform: 'facebook', input: 'fb.com/dripnepal', kept: 'dripnepal' },
      {
        platform: 'facebook',
        input: 'https://www.facebook.com/profile.php?id=100012345678&ref=x',
        kept: 'profile.php?id=100012345678',
      },
      {
        platform: 'facebook',
        input: 'profile.php?id=100012345678',
        kept: 'profile.php?id=100012345678',
      },
      { platform: 'facebook', input: 'https://web.facebook.com/dripnepal', kept: 'dripnepal' },
      { platform: 'whatsapp', input: '9812345678', kept: '+9779812345678' },
      { platform: 'whatsapp', input: '+977 981-2345678', kept: '+9779812345678' },
    ] as const)
    .run(({ assert }, { platform, input, kept }) => {
      assert.equal(socialValue(platform, input), kept)
    })

  test('T-UI-070 {platform}: {input} is refused')
    .with([
      { platform: 'instagram', input: 'https://evil.example/dripnepal' },
      { platform: 'instagram', input: 'https://instagram.com.evil.example/dripnepal' },
      { platform: 'instagram', input: 'https://instagram.com@evil.example/dripnepal' },
      { platform: 'instagram', input: 'javascript:alert(1)' },
      { platform: 'instagram', input: 'https://www.instagram.com/p/Cxyz/' },
      { platform: 'instagram', input: 'drip nepal' },
      { platform: 'instagram', input: 'a'.repeat(31) },
      { platform: 'tiktok', input: 'https://vm.tiktok.com/ZMabc/' },
      { platform: 'facebook', input: 'https://www.facebook.com/share/1AbCdEf/' },
      { platform: 'facebook', input: 'https://www.facebook.com/groups/thrift' },
      { platform: 'facebook', input: 'abc' },
      // The services' own pages, typed as a handle or pasted.
      { platform: 'facebook', input: 'groups' },
      { platform: 'facebook', input: 'profile.php' },
      { platform: 'facebook', input: 'https://www.facebook.com/marketplace' },
      { platform: 'instagram', input: 'explore' },
      { platform: 'instagram', input: 'https://www.instagram.com/reels/' },
      { platform: 'whatsapp', input: '014412345' },
      { platform: 'whatsapp', input: 'https://wa.me/9779812345678' },
    ] as const)
    .run(({ assert }, { platform, input }) => {
      assert.isNull(socialValue(platform, input))
    })
})

test.group('T-UI-070 the links', () => {
  test('T-UI-070 one for each field filled in, WhatsApp first, with the message', ({ assert }) => {
    const links = shopLinks(
      {
        whatsapp: '+9779812345678',
        instagram: 'drip.nepal',
        tiktok: 'dripnepal',
        facebook: 'profile.php?id=100012345678',
      },
      'Hi, about my order DN-1 & more'
    )
    assert.deepEqual(links, [
      {
        platform: 'whatsapp',
        href: 'https://wa.me/9779812345678?text=Hi%2C%20about%20my%20order%20DN-1%20%26%20more',
      },
      { platform: 'instagram', href: 'https://www.instagram.com/drip.nepal/' },
      { platform: 'tiktok', href: 'https://www.tiktok.com/@dripnepal' },
      { platform: 'facebook', href: 'https://www.facebook.com/profile.php?id=100012345678' },
    ])
  })

  test('T-UI-070 none for a shop with none filled in', ({ assert }) => {
    const none = { whatsapp: null, instagram: null, tiktok: null, facebook: null }
    assert.deepEqual(shopLinks(none), [])
    assert.deepEqual(shopLinks({ ...none, whatsapp: '+9779812345678' }), [
      { platform: 'whatsapp', href: 'https://wa.me/9779812345678' },
    ])
  })
})
