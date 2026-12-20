import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { test } from '@japa/runner'
import { pageCanonical } from '#shared/ui/page_canonical'

/*
 * T-CAT-006 (docs/08 §2.2; ADR-0017 decision 8; docs/07 §3.8; chat part C4), the part that names a
 * page's address in the tag a shared link is previewed from (`og:url`): it is the page's canonical
 * address, `seo.canonical` of its props, and the tag is left out of a page that has none. A page's
 * own address may hold a token (`/messages/open/{token}`, `/verify-email?token=`,
 * `/reset-password?token=`), which phones and apps may take from that tag when somebody shares the
 * page. The pages in the server's HTML are the functional specs of each page; this one has the
 * rule and reads the one component that writes the tag.
 */

test.group('T-CAT-006 the canonical address of a page', () => {
  test('T-CAT-006 a page with `seo.canonical` names it, as the server wrote it', ({ assert }) => {
    const canonical = 'https://dripnepal.test/p/organic-cotton-crew-tee-ab12cd34'
    assert.equal(
      pageCanonical({ seo: { canonical, json_ld: '{}' }, appUrl: 'https://x' }),
      canonical
    )
    assert.equal(
      pageCanonical({ seo: { canonical: 'https://dripnepal.test/messages' } }),
      'https://dripnepal.test/messages'
    )
  })

  test('T-CAT-006 a page without `seo`, without a canonical or with one that is not text names none', ({
    assert,
  }) => {
    for (const props of [
      {},
      { seo: null },
      { seo: {} },
      { seo: { canonical: '' } },
      { seo: { canonical: null } },
      { seo: { canonical: 42 } },
      { seo: 'https://dripnepal.test/' },
      null,
      undefined,
      'props',
    ]) {
      assert.isNull(pageCanonical(props), JSON.stringify(props))
    }
  })

  test('T-CAT-006 the page’s own address is never the one that the tag names, and a page with none has no tag', ({
    assert,
  }) => {
    const source = readFileSync(
      fileURLToPath(new URL('../../../inertia/components/seo/social_meta.tsx', import.meta.url)),
      'utf8'
    )
      .replaceAll(/\{\/\*[\s\S]*?\*\/\}/g, '')
      .replaceAll(/(?<=^|[\s{(])\/\*[\s\S]*?\*\//gm, '')
      .replaceAll(/^\s*\/\/.*$/gm, '')
    // The address comes from the canonical, and the tag exists only when there is one.
    assert.include(source, 'const canonical = pageCanonical(props)')
    assert.match(
      source,
      /\{canonical !== null && \(\s*<meta head-key="og:url" property="og:url" content=\{absolute\(canonical\)\} \/>\s*\)\}/
    )
    // `usePage().url`, which holds the token of a token page, is not read at all.
    assert.notMatch(source, /\{[^}]*\burl\b[^}]*\}\s*=\s*usePage/)
    assert.lengthOf(source.match(/og:url/g) ?? [], 2)
    assert.lengthOf(source.match(/property="og:url"/g) ?? [], 1)
  })
})
