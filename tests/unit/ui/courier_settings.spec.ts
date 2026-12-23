import { test } from '@japa/runner'
import {
  accountsForMode,
  changedCourierSettings,
  courierModeChoices,
  initialDefaultAccount,
  logisticsSettingsBody,
} from '#shared/ui/courier_settings'

/*
 * T-UI-035 (docs/10 §6; R1-S part 6c-i): what the Courier section of the seller's Shipping
 * page offers (docs/08 §2.5 "Courier section of Shipping" row). DripNepal's account is
 * offered only to a shop staff allowed on an active one that has no active account of its
 * own; the shop's own account can be chosen once one is active; the mode in force is
 * always shown; the account list holds the active accounts of the mode's owner type.
 */
const OWN_ACTIVE = { id: 'own-1', owner_type: 'shop', status: 'active' }
const OWN_PENDING = { id: 'own-2', owner_type: 'shop', status: 'pending' }
const OWN_INVALID = { id: 'own-3', owner_type: 'shop', status: 'invalid' }
const PLATFORM_ACTIVE = { id: 'dn-1', owner_type: 'platform', status: 'active' }
const PLATFORM_SUSPENDED = { id: 'dn-2', owner_type: 'platform', status: 'suspended' }

test.group('T-UI-035 the courier modes the Shipping page offers', () => {
  test('T-UI-035 a shop with no account may only ship itself; its own account shows, not offered', ({
    assert,
  }) => {
    assert.deepEqual(courierModeChoices('manual', []), [
      { mode: 'manual', enabled: true },
      { mode: 'vendor', enabled: false },
    ])
  })

  test('T-UI-035 its own account can be chosen once one is active, not while pending or refused', ({
    assert,
  }) => {
    const waiting = courierModeChoices('manual', [OWN_PENDING, OWN_INVALID])
    assert.deepEqual(waiting, [
      { mode: 'manual', enabled: true },
      { mode: 'vendor', enabled: false },
    ])
    const ready = courierModeChoices('manual', [OWN_PENDING, OWN_ACTIVE])
    assert.deepEqual(ready, [
      { mode: 'manual', enabled: true },
      { mode: 'vendor', enabled: true },
    ])
  })

  test("T-UI-035 DripNepal's account is offered only when staff allowed an active one and the shop has no active account of its own", ({
    assert,
  }) => {
    assert.deepInclude(courierModeChoices('manual', [PLATFORM_ACTIVE]), {
      mode: 'platform',
      enabled: true,
    })
    // A pending own account does not take DripNepal's away.
    assert.deepInclude(courierModeChoices('manual', [PLATFORM_ACTIVE, OWN_PENDING]), {
      mode: 'platform',
      enabled: true,
    })
    // An active own account does (the server's `own_account_active`).
    assert.notDeepInclude(
      courierModeChoices('manual', [PLATFORM_ACTIVE, OWN_ACTIVE]).map((choice) => choice.mode),
      'platform'
    )
    // A suspended platform account is not offered.
    assert.notInclude(
      courierModeChoices('manual', [PLATFORM_SUSPENDED]).map((choice) => choice.mode),
      'platform'
    )
  })

  test('T-UI-035 the mode in force is always shown, even when it can no longer be chosen', ({
    assert,
  }) => {
    assert.deepInclude(courierModeChoices('platform', [PLATFORM_SUSPENDED]), {
      mode: 'platform',
      enabled: false,
    })
    assert.deepInclude(courierModeChoices('platform', [PLATFORM_ACTIVE, OWN_ACTIVE]), {
      mode: 'platform',
      enabled: false,
    })
    assert.deepInclude(courierModeChoices('vendor', [OWN_INVALID]), {
      mode: 'vendor',
      enabled: false,
    })
  })

  test('T-UI-035 each mode lists the active accounts of its owner type, and manual none', ({
    assert,
  }) => {
    const all = [OWN_ACTIVE, OWN_PENDING, PLATFORM_ACTIVE, PLATFORM_SUSPENDED]
    assert.deepEqual(accountsForMode('vendor', all), [OWN_ACTIVE])
    assert.deepEqual(accountsForMode('platform', all), [PLATFORM_ACTIVE])
    assert.deepEqual(accountsForMode('manual', all), [])
  })

  test('T-UI-035 the form starts with the saved account while it is listed, else none; with none saved, the only one', ({
    assert,
  }) => {
    const second = { id: 'own-4', owner_type: 'shop', status: 'active' }
    assert.equal(initialDefaultAccount('vendor', 'own-4', [OWN_ACTIVE, second]), 'own-4')
    assert.equal(initialDefaultAccount('vendor', null, [OWN_ACTIVE]), 'own-1')
    assert.equal(initialDefaultAccount('vendor', 'own-9', [OWN_ACTIVE, second]), '')
    // A saved account out of use is never replaced by another, even the only one left.
    assert.equal(initialDefaultAccount('vendor', 'own-9', [OWN_ACTIVE]), '')
    assert.equal(initialDefaultAccount('vendor', null, [OWN_ACTIVE, second]), '')
    assert.equal(initialDefaultAccount('manual', 'own-1', [OWN_ACTIVE]), '')
  })

  test('T-UI-035 the body sends no account for manual and none until one is chosen', ({
    assert,
  }) => {
    assert.deepEqual(logisticsSettingsBody('manual', 'own-1'), {
      fulfillment_mode: 'manual',
      default_account_id: null,
    })
    assert.deepEqual(logisticsSettingsBody('vendor', 'own-1'), {
      fulfillment_mode: 'vendor',
      default_account_id: 'own-1',
    })
    assert.deepEqual(logisticsSettingsBody('vendor', ''), {
      fulfillment_mode: 'vendor',
      default_account_id: null,
    })
  })
})

test.group('T-UI-092 the courier settings changed on another device', () => {
  const saved = { fulfillment_mode: 'vendor', default_account_id: 'own-1', is_enabled: true }

  test("T-UI-092 names the choices that differ, and not staff's switch", ({ assert }) => {
    assert.deepEqual(changedCourierSettings(saved, { ...saved, is_enabled: false } as never), [])
    assert.deepEqual(
      changedCourierSettings(saved, { ...saved, default_account_id: null } as never),
      ['default_account_id']
    )
    assert.deepEqual(
      changedCourierSettings(saved, { fulfillment_mode: 'manual', default_account_id: null }),
      ['fulfillment_mode', 'default_account_id']
    )
  })
})
