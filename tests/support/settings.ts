import db from '@adonisjs/lucid/services/db'

/*
 * Helpers for the specs of the cached platform settings (`checkoutStatus` and
 * `chatEnabled`, `#modules/platform/settings`): a clock the test moves, and a
 * database that cannot be reached. The caches are per process and outlive a
 * test's rolled-back transaction, so a spec that uses these also resets them
 * before and after each test.
 */

// A clock the test moves: `Date.now` reads it until `restore` is called.
export function fakeClock() {
  const real = Date.now
  let offset = 0
  Date.now = () => real() + offset
  return {
    advance: (ms: number) => {
      offset += ms
    },
    restore: () => {
      Date.now = real
    },
  }
}

/*
 * Makes every read of the settings fail with SQLSTATE 57P01 until `restore` is called, as a
 * broken database would, and counts the attempts. The message could quote a value or an address;
 * the log must carry neither.
 */
export function failReads() {
  const own = Object.hasOwn(db, 'connection')
  const original = db.connection
  const state = { reads: 0 }
  db.connection = (() => {
    state.reads += 1
    throw Object.assign(new Error('could not connect to 10.0.0.7 as app'), { code: '57P01' })
  }) as typeof db.connection
  return {
    state,
    restore: () => {
      if (own) db.connection = original
      else Reflect.deleteProperty(db, 'connection')
    },
  }
}
