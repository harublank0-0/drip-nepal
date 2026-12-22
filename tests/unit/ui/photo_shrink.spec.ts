import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from '@japa/runner'
import { CHAT_PHOTO_LIMITS, MEDIA_UPLOAD_LIMITS, PHOTO_SHRINK } from '#shared/constants/limits'
import {
  MAX_INPUT_BYTES,
  SHRINK_BACKGROUND,
  SHRINK_JPEG_QUALITY,
  SHRINK_TYPE,
  refusalAfter,
  refusalBefore,
  shrinkPlan,
  shrinkSize,
} from '#shared/ui/photo_shrink'

/*
 * T-UI-077 (docs/08 §3.1 "Photos in chat", "Made smaller first", §4.3 `PhotoAttachments`; docs/09
 * §13.12 rules 11 and 15; docs/00 A-74 and A-76; chat part C5): the photo made smaller in the
 * browser, with no browser. The size it is drawn at, what every photo is drawn as, and which files
 * are refused before they are opened and after they are made smaller. The canvas half, the
 * orientation and that no EXIF or GPS is in the bytes that go up, is a browser check, not this
 * test; the last group only reads its source to see that it applies these rules, and in this order.
 */

const MEGABYTE = 1_048_576

test.group('T-UI-077 the size a photo is drawn at', () => {
  test('T-UI-077 the rounding is pinned at the edges', ({ assert }) => {
    // The long side is 1,600 exactly and the short side never falls under 1 px.
    assert.deepEqual(shrinkSize({ width: 1601, height: 1 }), { width: 1600, height: 1 })
    assert.deepEqual(shrinkSize({ width: 1, height: 1601 }), { width: 1, height: 1600 })
    assert.deepEqual(shrinkSize({ width: 4032, height: 3024 }), { width: 1600, height: 1200 })
    // A portrait photo is the same turned: its height is the long side.
    assert.deepEqual(shrinkSize({ width: 3024, height: 4032 }), { width: 1200, height: 1600 })
    // 1,600 exactly is left alone, and a 1 × 1 stays a pixel.
    assert.deepEqual(shrinkSize({ width: 1600, height: 1600 }), { width: 1600, height: 1600 })
    assert.deepEqual(shrinkSize({ width: 1600, height: 1000 }), { width: 1600, height: 1000 })
    assert.deepEqual(shrinkSize({ width: 1, height: 1 }), { width: 1, height: 1 })
    // The short side is rounded, halves up: 800.5 is 801, and 1,199.25 is 1,199.
    assert.deepEqual(shrinkSize({ width: 3200, height: 1601 }), { width: 1600, height: 801 })
    assert.deepEqual(shrinkSize({ width: 1601, height: 1200 }), { width: 1600, height: 1199 })
  })

  test('T-UI-077 a photo is never enlarged', ({ assert }) => {
    assert.deepEqual(shrinkSize({ width: 800, height: 600 }), { width: 800, height: 600 })
    assert.deepEqual(shrinkSize({ width: 1599, height: 1 }), { width: 1599, height: 1 })
    assert.deepEqual(shrinkSize({ width: 1, height: 1599 }), { width: 1, height: 1599 })
    // A size that is not whole is rounded, and nothing under 1 px is drawn.
    assert.deepEqual(shrinkSize({ width: 799.6, height: 600.4 }), { width: 800, height: 600 })
    assert.deepEqual(shrinkSize({ width: 0, height: 0 }), { width: 1, height: 1 })
  })

  test('T-UI-077 the aspect ratio is kept and the long side is at most 1,600', ({ assert }) => {
    const sizes = [
      { width: 6000, height: 4000 },
      { width: 4000, height: 6000 },
      { width: 12_000, height: 9000 },
      { width: 5000, height: 3333 },
      { width: 3000, height: 3000 },
      { width: 1800, height: 1200 },
    ]
    for (const size of sizes) {
      const drawn = shrinkSize(size)
      assert.equal(
        Math.max(drawn.width, drawn.height),
        CHAT_PHOTO_LIMITS.longSide,
        JSON.stringify(size)
      )
      assert.isBelow(
        Math.abs(drawn.width / drawn.height - size.width / size.height),
        0.01,
        JSON.stringify(size)
      )
    }
    assert.deepEqual(shrinkSize({ width: 6000, height: 4000 }), { width: 1600, height: 1067 })
  })

  test('T-UI-077 each side is at least 1 px, however long the photo is', ({ assert }) => {
    assert.deepEqual(shrinkSize({ width: 100_000, height: 1 }), { width: 1600, height: 1 })
    assert.deepEqual(shrinkSize({ width: 1, height: 100_000 }), { width: 1, height: 1600 })
    assert.deepEqual(shrinkSize({ width: 4000, height: 1 }), { width: 1600, height: 1 })
  })

  test('T-UI-077 another long side is a parameter, and the default is the chat limit', ({
    assert,
  }) => {
    assert.deepEqual(shrinkSize({ width: 4032, height: 3024 }, 800), { width: 800, height: 600 })
    assert.deepEqual(shrinkSize({ width: 4032, height: 3024 }, CHAT_PHOTO_LIMITS.longSide), {
      width: 1600,
      height: 1200,
    })
    assert.equal(CHAT_PHOTO_LIMITS.longSide, 1600)
  })
})

test.group('T-UI-077 what every photo is drawn as', () => {
  test('T-UI-077 a big photo, a small one and a PNG are all drawn again as the same JPEG', ({
    assert,
  }) => {
    const plans = [
      shrinkPlan({ width: 4032, height: 3024, type: 'image/jpeg' }),
      // A small photo is drawn again too, so no file leaves the device with its EXIF.
      shrinkPlan({ width: 320, height: 240, type: 'image/jpeg' }),
      // A PNG becomes a JPEG, as does a WebP, and a file that declares no type.
      shrinkPlan({ width: 800, height: 600, type: 'image/png' }),
      shrinkPlan({ width: 800, height: 600, type: 'image/webp' }),
      shrinkPlan({ width: 800, height: 600 }),
    ]
    for (const plan of plans) {
      assert.equal(plan.type, 'image/jpeg')
      assert.equal(plan.quality, 0.85)
      // Transparent parts are drawn on white.
      assert.equal(plan.background, '#ffffff')
    }
    assert.deepEqual(
      plans.map((plan) => [plan.width, plan.height]),
      [
        [1600, 1200],
        [320, 240],
        [800, 600],
        [800, 600],
        [800, 600],
      ]
    )
  })

  test('T-UI-077 the numbers of A-76 are the constants of the limits, and what goes up is an image type the upload takes', ({
    assert,
  }) => {
    assert.equal(SHRINK_JPEG_QUALITY, 0.85)
    assert.equal(SHRINK_JPEG_QUALITY, PHOTO_SHRINK.jpegQuality)
    assert.equal(MAX_INPUT_BYTES, 50 * MEGABYTE)
    assert.equal(MAX_INPUT_BYTES, PHOTO_SHRINK.maxInputBytes)
    assert.equal(SHRINK_TYPE, 'image/jpeg')
    assert.equal(SHRINK_BACKGROUND, '#ffffff')
    assert.include(MEDIA_UPLOAD_LIMITS.imageTypes as readonly string[], SHRINK_TYPE)
  })
})

test.group('T-UI-077 what is refused before a file is opened', () => {
  test('T-UI-077 a declared type that is not an image is not a photo', ({ assert }) => {
    for (const type of ['application/pdf', 'text/plain', 'video/mp4', 'application/octet-stream']) {
      assert.equal(refusalBefore({ type, size: 1000 }), 'not_photo', type)
    }
  })

  test('T-UI-077 an image type is tried, also one the browser may not open, and so is an empty type', ({
    assert,
  }) => {
    for (const type of ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/gif']) {
      assert.isNull(refusalBefore({ type, size: 1000 }), type)
    }
    assert.isNull(refusalBefore({ type: 'IMAGE/JPEG', size: 1000 }))
    // Some phones and desktops declare no type at all.
    assert.isNull(refusalBefore({ type: '', size: 1000 }))
  })

  test('T-UI-077 a file above 50 MB is too large, and 50 MB itself is not', ({ assert }) => {
    assert.isNull(refusalBefore({ type: 'image/jpeg', size: 50 * MEGABYTE }))
    assert.equal(refusalBefore({ type: 'image/jpeg', size: 50 * MEGABYTE + 1 }), 'too_large')
    assert.equal(refusalBefore({ type: '', size: 80 * MEGABYTE }), 'too_large')
  })

  test('T-UI-077 a file that is neither a photo nor small enough is said not to be a photo', ({
    assert,
  }) => {
    assert.equal(refusalBefore({ type: 'application/pdf', size: 80 * MEGABYTE }), 'not_photo')
  })
})

test.group('T-UI-077 what is refused after a photo is made smaller', () => {
  test('T-UI-077 a result above 10 MB is too large, and 10 MB itself is not', ({ assert }) => {
    assert.equal(MEDIA_UPLOAD_LIMITS.maxBytes, 10 * MEGABYTE)
    assert.isNull(refusalAfter({ size: 10 * MEGABYTE }))
    assert.equal(refusalAfter({ size: 10 * MEGABYTE + 1 }), 'too_large')
    assert.isNull(refusalAfter({ size: 300_000 }))
  })
})

const withoutComments = (source: string) =>
  source.replaceAll(/(?<=^|[\s{(])\/\*[\s\S]*?\*\//gm, '').replaceAll(/^\s*\/\/.*$/gm, '')

test.group('T-UI-077 the canvas half applies these rules, in this order', () => {
  const source = withoutComments(
    readFileSync(join(process.cwd(), 'inertia', 'lib', 'shrink_photo.ts'), 'utf8')
  )

  test('T-UI-077 a file is refused before anything opens it, and the result after it is drawn', ({
    assert,
  }) => {
    // Inside `shrinkPhoto`: the refusal, the two ways to open, the plan, the encoding, the refusal after.
    const body = source.slice(source.indexOf('export async function shrinkPhoto'))
    const steps = [
      'refusalBefore(',
      'openAsBitmap(',
      'openAsImage(',
      'shrinkPlan(',
      'encode(',
      'refusalAfter(',
    ].map((step) => body.indexOf(step))
    assert.notInclude(steps, -1)
    assert.deepEqual(
      steps,
      [...steps].sort((a, b) => a - b)
    )
    assert.include(source, 'canvas.toBlob(')
    // What is drawn is the plan, not numbers of its own.
    assert.include(source, 'plan.background')
    assert.include(source, 'plan.type')
    assert.include(source, 'plan.quality')
  })

  test('T-UI-077 the browser turns the photo upright, and a decode that fails falls back, then gives up', ({
    assert,
  }) => {
    assert.include(source, "imageOrientation: 'from-image'")
    assert.include(source, 'image.decode()')
    assert.include(source, "reason: 'cannot_open'")
    assert.include(source, "imageSmoothingQuality = 'high'")
  })

  test('T-UI-077 the bitmap is closed, the address revoked and the canvas released, whatever happens', ({
    assert,
  }) => {
    assert.match(source, /finally\s*\{[\s\S]*decoded\.release\(\)[\s\S]*canvas\.width = 0/)
    assert.include(source, 'bitmap.close()')
    // Every address made for the fallback is revoked, also when the decode fails.
    assert.equal(source.split('URL.createObjectURL(').length - 1, 1)
    assert.isAtLeast(source.split('URL.revokeObjectURL(').length - 1, 2)
  })

  test('T-UI-077 only the page canvas is used: no worker, no offscreen canvas, no storage, no log', ({
    assert,
  }) => {
    for (const word of [
      'OffscreenCanvas',
      'Worker',
      'localStorage',
      'sessionStorage',
      'indexedDB',
      'console.',
    ]) {
      assert.notInclude(source, word)
    }
  })
})
