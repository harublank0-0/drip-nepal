import { readFile } from 'node:fs/promises'
import { test } from '@japa/runner'
import app from '@adonisjs/core/services/app'
import { SETTING_LIMITS } from '#shared/constants/limits'
import {
  messageLength,
  refusesMessage,
  requestsFor,
  SETTING_CHANGES,
  type SettingChange,
} from '#shared/ui/setting_changes'
import {
  isChangeableKey,
  readSettingValue,
  settingChangeAsks,
  SETTINGS,
} from '#modules/platform/domain/settings'

/*
 * T-UI-099: the changes the settings page offers (docs/08 §3.1 "Settings";
 * docs/06 §13.6). Checkout is turned off before its message is saved; an
 * unchanged message is not sent; a second press sends only what is left. Each
 * change is one the server takes, and its dialog shows a code field exactly
 * where the server wants a code (docs/07 §3.10).
 */

const CHANGES = Object.keys(SETTING_CHANGES) as SettingChange[]
const NONE = new Set<string>()
const same = { typed: 'Back at noon.', stored: 'Back at noon.' }
const OFF = { key: 'checkout_enabled', value: false }

test.group('T-UI-099 the changes of the settings page', () => {
  test('T-UI-099 checkout goes off first and the message after it', ({ assert }) => {
    const message = { typed: ' Back at one. ', stored: 'Back at noon.' }
    assert.deepEqual(requestsFor('checkout_off', message, NONE), [
      OFF,
      { key: 'maintenance_banner', value: 'Back at one.' },
    ])
  })

  test('T-UI-099 an unchanged message is not sent, and a cleared one is', ({ assert }) => {
    assert.deepEqual(requestsFor('checkout_off', same, NONE), [OFF])
    assert.deepEqual(requestsFor('banner', same, NONE), [])
    assert.deepEqual(requestsFor('banner', { typed: '  ', stored: 'Back at noon.' }, NONE), [
      { key: 'maintenance_banner', value: '' },
    ])
  })

  test('T-UI-099 the next press sends only what did not get through', ({ assert }) => {
    const message = { typed: 'Back at one.', stored: '' }
    assert.deepEqual(requestsFor('checkout_off', message, new Set(['checkout_enabled'])), [
      { key: 'maintenance_banner', value: 'Back at one.' },
    ])
  })

  test('T-UI-099 only the two dialogs with the message in them ever send it', ({ assert }) => {
    const message = { typed: 'Changed', stored: '' }
    for (const change of CHANGES) {
      const sends = requestsFor(change, message, NONE).some(
        (request) => request.key === 'maintenance_banner'
      )
      assert.equal(sends, change === 'checkout_off' || change === 'banner', change)
    }
  })

  test('T-UI-099 the server takes every change, and asks for a code where the dialog shows the field', ({
    assert,
  }) => {
    for (const change of CHANGES) {
      const { key, value, asksCode } = SETTING_CHANGES[change]
      if (!isChangeableKey(key)) throw new Error(`${key} is no setting`)
      assert.isTrue(readSettingValue(key, value).ok, change)
      assert.equal(settingChangeAsks(key, value) === 'code', asksCode, change)
      assert.notEqual(settingChangeAsks(key, value), 'step_up', change)
    }
  })

  test('T-UI-099 the message has the length the server counts, in characters', ({ assert }) => {
    assert.equal(SETTING_LIMITS.banner.max, SETTINGS.maintenance_banner.max)
    assert.equal(messageLength(' 👕👕 '), 2)
    for (const [length, ok] of [
      [280, true],
      [281, false],
    ] as const) {
      assert.equal(readSettingValue('maintenance_banner', '👕'.repeat(length)).ok, ok)
    }
  })

  test('T-UI-099 a message that is too long never holds the switch: the dialog refuses it only alone', ({
    assert,
  }) => {
    const long = 'क'.repeat(281)
    assert.isFalse(refusesMessage('checkout_off', long, false))
    assert.deepEqual(requestsFor('checkout_off', { typed: long, stored: '' }, NONE)[0], OFF)
    assert.isTrue(refusesMessage('checkout_off', long, true), 'checkout is off already')
    assert.isTrue(refusesMessage('banner', long, false))
    assert.isFalse(refusesMessage('banner', long.slice(1), false))
  })

  test('T-UI-099 each change has the words of its dialog', async ({ assert }) => {
    const catalog = JSON.parse(
      await readFile(app.makePath('resources/lang/en/admin.json'), 'utf8')
    ) as Record<string, string>
    for (const change of CHANGES) {
      for (const part of ['title', 'consequence', 'confirm', 'done']) {
        assert.isString(catalog[`settings.${change}.${part}`], `${change}.${part}`)
      }
    }
  })
})
