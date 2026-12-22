import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from '@japa/runner'
import { CHAT_EMOJI, emojiStep, insertEmoji } from '#shared/ui/chat_emoji'
import { MESSAGE_MAX, draftState } from '#shared/ui/chat_thread'

/*
 * T-UI-081 (docs/08 §3.1 "The ⋮ menu, blocks and emails in chat", §9.2): the composer's emoji,
 * their names, where a pressed one goes in the text, and where the grid's keys move.
 */
const chat = JSON.parse(
  readFileSync(join(process.cwd(), 'resources', 'lang', 'en', 'chat.json'), 'utf8')
) as Record<string, string>

test.group('T-UI-081 the emoji list', () => {
  test('T-UI-081 the 24 emoji in their order, each with its name in the catalog', ({ assert }) => {
    assert.deepEqual(
      CHAT_EMOJI.map(({ emoji, name }) => [emoji, chat[name.replace(/^chat\./, '')]]),
      [
        ['🙂', 'Slightly smiling face'],
        ['😀', 'Grinning face'],
        ['😂', 'Face with tears of joy'],
        ['😍', 'Smiling face with heart eyes'],
        ['🥰', 'Smiling face with hearts'],
        ['😊', 'Smiling face with smiling eyes'],
        ['😉', 'Winking face'],
        ['😢', 'Crying face'],
        ['😮', 'Surprised face'],
        ['😅', 'Grinning face with sweat'],
        ['🤔', 'Thinking face'],
        ['👍', 'Thumbs up'],
        ['👎', 'Thumbs down'],
        ['🙏', 'Folded hands'],
        ['👏', 'Clapping hands'],
        ['👋', 'Waving hand'],
        ['❤️', 'Red heart'],
        ['🔥', 'Fire'],
        ['🎉', 'Party popper'],
        ['✨', 'Sparkles'],
        ['✅', 'Check mark'],
        ['❌', 'Cross mark'],
        ['📦', 'Package'],
        ['🛍️', 'Shopping bags'],
      ]
    )
  })

  test('T-UI-081 all different, one or two code points, no joiner and no skin tone', ({
    assert,
  }) => {
    assert.lengthOf(new Set(CHAT_EMOJI.map(({ emoji }) => emoji)), 24)
    assert.lengthOf(new Set(CHAT_EMOJI.map(({ name }) => name)), 24)
    for (const { emoji } of CHAT_EMOJI) {
      assert.oneOf([...emoji].length, [1, 2], emoji)
      assert.notMatch(emoji, /\u200D|[\u{1F3FB}-\u{1F3FF}]/u, emoji)
    }
  })

  test('T-UI-081 the counter counts code points', ({ assert }) => {
    assert.equal(draftState('🙂').length, 1)
    assert.equal(draftState('❤️').length, 2)
    assert.equal(draftState('🛍️').length, 2)
  })
})

test.group('T-UI-081 where a pressed emoji goes', () => {
  // The offsets are a textarea's `selectionStart` and `selectionEnd`: UTF-16 units.
  test('T-UI-081 {label}')
    .with([
      { label: 'in an empty text', text: '', start: 0, end: 0, result: '🔥', caret: 2 },
      { label: 'at the start', text: 'hello', start: 0, end: 0, result: '🔥hello', caret: 2 },
      { label: 'in the middle', text: 'hello', start: 2, end: 2, result: 'he🔥llo', caret: 4 },
      { label: 'at the end', text: 'hello', start: 5, end: 5, result: 'hello🔥', caret: 7 },
      { label: 'over a selection', text: 'hello', start: 1, end: 4, result: 'h🔥o', caret: 3 },
      { label: 'after another emoji', text: '🙂a', start: 2, end: 2, result: '🙂🔥a', caret: 4 },
      { label: 'over another emoji', text: 'a🙂b', start: 1, end: 3, result: 'a🔥b', caret: 3 },
    ])
    .run(({ assert }, { text, start, end, result, caret }) => {
      assert.deepEqual(insertEmoji(text, start, end, '🔥'), { text: result, caret })
    })
})

test.group('T-UI-081 the keys of the grid', () => {
  test('T-UI-081 {key} from {from} goes to {to}')
    .with([
      { key: 'ArrowRight', from: 0, to: 1 },
      { key: 'ArrowRight', from: 7, to: 8 },
      { key: 'ArrowRight', from: 23, to: 23 },
      { key: 'ArrowLeft', from: 8, to: 7 },
      { key: 'ArrowLeft', from: 0, to: 0 },
      { key: 'ArrowDown', from: 3, to: 11 },
      { key: 'ArrowDown', from: 15, to: 23 },
      { key: 'ArrowDown', from: 16, to: 16 },
      { key: 'ArrowUp', from: 23, to: 15 },
      { key: 'ArrowUp', from: 8, to: 0 },
      { key: 'ArrowUp', from: 7, to: 7 },
      { key: 'Home', from: 13, to: 0 },
      { key: 'End', from: 13, to: 23 },
    ])
    .run(({ assert }, { key, from, to }) => {
      assert.equal(emojiStep(from, key), to)
    })

  test('T-UI-081 any other key is not the grid’s', ({ assert }) => {
    for (const key of ['Enter', ' ', 'Escape', 'Tab', 'a']) {
      assert.isNull(emojiStep(0, key))
    }
  })
})

// Comments are removed, so that only the code is read.
const source = (path: string) =>
  readFileSync(join(process.cwd(), path), 'utf8')
    .replaceAll(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replaceAll(/(?<=^|[\s{(])\/\*[\s\S]*?\*\//gm, '')
    .replaceAll(/^\s*\/\/.*$/gm, '')

test.group('T-UI-081 a text that gets too long', () => {
  test('T-UI-081 it is kept whole, with the counter in error', ({ assert }) => {
    const full = 'a'.repeat(MESSAGE_MAX)
    const after = insertEmoji(full, full.length, full.length, '❤️')
    assert.equal(after.text, `${full}❤️`)
    const state = draftState(after.text)
    assert.equal(state.over, 2)
    assert.isTrue(state.counter)
  })
})

test.group('T-UI-081 the emoji button’s source', () => {
  test('T-UI-081 the button shows by CSS, where the pointer is fine', ({ assert }) => {
    const picker = source('inertia/components/chat/emoji_picker.tsx')
    assert.match(picker, /className="hidden [^"]*\bpointer-fine:inline-flex\b[^"]*"/)
    assert.notInclude(picker, 'matchMedia')
  })

  test('T-UI-081 it stands between "Add photos" and the field', ({ assert }) => {
    const composer = source('inertia/components/chat/composer.tsx')
    assert.match(composer, /\{photos\?\.attach\}\s*<EmojiPicker\b[^>]*\/>\s*<label\b/)
  })

  test('T-UI-081 no library and no picture file', ({ assert }) => {
    const imports = ['shared/ui/chat_emoji.ts', 'inertia/components/chat/emoji_picker.tsx'].flatMap(
      (path) => [...source(path).matchAll(/\bfrom '([^']+)'/g)].map((match) => match[1])
    )
    assert.sameMembers(imports, [
      'react',
      'lucide-react',
      '@shared/ui/chat_emoji',
      '~/lib/chat_text',
      '~/components/ui/button',
      '~/components/ui/popover',
    ])
  })
})
