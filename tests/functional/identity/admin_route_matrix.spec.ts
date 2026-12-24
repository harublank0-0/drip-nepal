import { randomUUID } from 'node:crypto'
import { test } from '@japa/runner'
import { staffMay, type PlatformPermission } from '#modules/identity/staff'
import { testBrowser, type Browser } from '#tests/support/browser'
import { minutesAgo, signIn, staffUser } from '#tests/support/courier_http'
import { adminRoutes, requestRoute } from '#tests/support/route_walk'
import { insertUser } from '#tests/support/schema_rows'
import { createOwnerShop } from '#tests/support/shops'

/*
 * T-SEC-030, the admin half of the matrix, generated from the route list (docs/07 §4.9): every
 * admin route and page × every staff role, a customer and a shop's owner. A route that is not in
 * the table fails, so a new one cannot come without its permission. A role without it is 403
 * `FORBIDDEN`; for a caller who is not staff the admin surface does not exist (404, docs/07 §4.2);
 * a guest, and staff without their second factor, are 401 on the API and sent on from a page.
 *
 * Requests carry an empty body and IDs of nothing, so nothing is written.
 */
const ASKS: Record<string, PlatformPermission> = {
  'admin.logistics': 'platform.logistics.manage',
  'admin.settings': 'platform.settings.manage',
  'adminListLogisticsAccounts': 'platform.logistics.manage',
  'adminCreateLogisticsAccount': 'platform.logistics.manage',
  'adminRekeyLogisticsAccount': 'platform.logistics.manage',
  'adminAllowShopOnLogisticsAccount': 'platform.logistics.manage',
  'adminRemoveShopFromLogisticsAccount': 'platform.logistics.manage',
  'adminSetLogisticsAccountStatus': 'platform.logistics.manage',
  'adminSetShopLogisticsEnabled': 'platform.logistics.manage',
  'adminListLogisticsBranches': 'platform.logistics.manage',
  'adminSyncLogisticsBranches': 'platform.logistics.manage',
  'adminUpdateLogisticsBranch': 'platform.logistics.manage',
  'adminListCourierBookings': 'platform.orders.intervene',
  'adminResolveCourierBooking': 'platform.orders.intervene',
  'adminRefreshCourierStatus': 'platform.orders.intervene',
  'adminListCourierEvents': 'platform.orders.intervene',
  'adminResolveCourierEvent': 'platform.orders.intervene',
  'adminRecordOrderVerification': 'platform.orders.intervene',
  'listPlatformSettings': 'platform.settings.manage',
  'updatePlatformSetting': 'platform.settings.manage',
}

const NOTHING = () => ({
  accountId: randomUUID(),
  shopId: randomUUID(),
  branchId: randomUUID(),
  courierEventId: randomUUID(),
  shopOrderNumber: 'DN-ZZZZZZZ-1',
  orderNumber: 'DN-ZZZZZZZ',
  key: 'no_such_setting',
})

async function answers(browser: Browser) {
  const all: Record<string, string> = {}
  for (const route of adminRoutes()) {
    const { status, body } = await requestRoute(browser, route, NOTHING())
    all[route.name] = route.page ? String(status) : `${status} ${body?.code ?? ''}`.trim()
  }
  return all
}

const every = (answer: (name: string, page: boolean) => string) =>
  Object.fromEntries(adminRoutes().map(({ name, page }) => [name, answer(name, page)]))

test.group('T-SEC-030 the admin permission matrix', (group) => {
  group.each.timeout(60_000)

  test('T-SEC-030 every admin route and page has a declared permission, and no other is declared', ({
    assert,
  }) => {
    assert.sameMembers(
      adminRoutes().map((route) => route.name),
      Object.keys(ASKS)
    )
  })

  test(
    'T-SEC-030 {$self} is refused every admin route whose permission it does not hold, and no other'
  )
    .with(['platform_admin', 'support_agent', 'catalog_moderator', 'finance_officer'])
    .run(async ({ assert }, role) => {
      const got = await answers(await signIn(await staffUser(role), minutesAgo(0)))
      const refused = every((name, page) => {
        if (!staffMay(role, ASKS[name])) return page ? '403' : '403 FORBIDDEN'
        // Served: whatever the empty body or the ID of nothing gives, but no refusal.
        assert.notMatch(got[name], /^(3|401|403|5)/, name)
        return got[name]
      })
      assert.deepEqual(got, refused)
    })

  test('T-SEC-030 a customer and a shop’s owner get 404 on every admin route', async ({
    assert,
  }) => {
    const { ownerId } = await createOwnerShop()
    for (const userId of [await insertUser(), ownerId]) {
      assert.deepEqual(
        await answers(await signIn(userId)),
        every((_, page) => (page ? '404' : '404 NOT_FOUND'))
      )
    }
  })

  test('T-SEC-030 a guest and an admin without the second factor get past no admin route', async ({
    assert,
  }) => {
    assert.deepEqual(
      await answers(testBrowser()),
      every((_, page) => (page ? '302' : '401 UNAUTHENTICATED'))
    )
    assert.deepEqual(
      await answers(await signIn(await staffUser('platform_admin'))),
      every((_, page) => (page ? '302' : '401 MFA_REQUIRED'))
    )
  })
})
