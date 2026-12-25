import { test } from '@japa/runner'
import { passwordStrength } from '#shared/ui/password_strength'

/*
 * T-UI-113 (docs/08 §2.3, note 216): the meter under the sign-up form's password. It is advice, so
 * what matters is that it never praises a password the server refuses, and never prefers symbols to
 * length (docs/07 §3.7).
 */
test('T-UI-113 nothing for an empty field', ({ assert }) => {
  assert.equal(passwordStrength(''), 0)
})

test('T-UI-113 weak while the server would refuse it, or for characters repeated', ({ assert }) => {
  assert.equal(passwordStrength('aB3$efgh9'), 1)
  assert.equal(passwordStrength('aB3$'.repeat(33)), 1)
  assert.equal(passwordStrength('aaaaaaaaaaaaaaaaaaaa'), 1)
  assert.equal(passwordStrength('1212121212121212'), 1)
})

test('T-UI-113 length counts most: four words are strong without symbols', ({ assert }) => {
  assert.equal(passwordStrength('mountainri'), 2)
  assert.equal(passwordStrength('mountain rice'), 2)
  assert.equal(passwordStrength('mountain rice tea'), 3)
  assert.equal(passwordStrength('mountain rice tea bus'), 4)
  assert.equal(passwordStrength('Mountain-77'), 3)
  assert.equal(passwordStrength('Mountain-77 rice tea bus'), 4)
})
