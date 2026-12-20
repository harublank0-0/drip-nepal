import { test } from '@japa/runner'
import { chatCookieName } from '#modules/messaging/domain/chat_token'

/*
 * T-SHOP-019, the name of the guest chat cookie (docs/07 §3.2 "The chat cookie"; 06 §13.8
 * "Guests"; chat part C3): `__Host-dn_chat` where cookies are `Secure`, in staging and production,
 * and `dn_chat` where they are not, in development and test. The cookie over HTTP, with the name
 * in force alone read and set, is in tests/functional/messaging/guest_scope.spec.ts.
 */
test.group('T-SHOP-019 the name of the chat cookie', () => {
  test('T-SHOP-019 where cookies are Secure it is __Host-dn_chat', ({ assert }) => {
    assert.equal(chatCookieName(true), '__Host-dn_chat')
  })

  test('T-SHOP-019 where they are not it is dn_chat', ({ assert }) => {
    assert.equal(chatCookieName(false), 'dn_chat')
  })
})
