import type { HttpContext } from '@adonisjs/core/http'
import { bookCourierShipment } from '#modules/orders/actions/book_courier_shipment'
import {
  cancelCourierBooking,
  courierBookingOptions,
  recordCourierCancellation,
} from '#modules/orders/actions/courier_bookings'
import { livePickupAddresses } from '#modules/shops/actions/pickup_addresses'
import { assertShopGate, assertShopPermission } from '#modules/shops/permissions'
import {
  accountJson,
  branchJson,
  settingsJson,
  shipmentJson,
} from '#transformers/courier_transformer'
import { pickupAddressJson } from '#transformers/seller/logistics_transformer'
import { idempotencyScope, sellerActor, sendIdempotent } from '#controllers/support/http'
import { assertKnownMembers } from '#validators/support/strict_keys'
import {
  BOOKING_MEMBERS,
  CANCEL_MEMBERS,
  CANCELLATION_MEMBERS,
  bookCourierShipmentValidator,
  cancelCourierBookingValidator,
  courierBookingOptionsValidator,
  recordCourierCancellationValidator,
} from '#validators/seller/logistics'

/*
 * Courier booking from the seller's order page (docs/06 §13.8; M6), under
 * `shop.orders.process` and the orders-process gate: the form's options, the
 * booking, its cancellation, and the courier's answer to that. All but the
 * options are ⚷.
 */
export default class CourierBookingsController {
  // getCourierBookingOptions
  async options(ctx: HttpContext) {
    this.#guards(ctx)
    // An `account_id` that is not a UUID is ignored, as before: the options of the default.
    const [, input] = await ctx.request.tryValidateUsing(courierBookingOptionsValidator)
    const options = await courierBookingOptions({
      shopId: ctx.shop.id,
      shopOrderNumber: ctx.params.shopOrderNumber,
      accountId: input?.account_id ?? null,
    })
    const addresses = await livePickupAddresses(ctx.shop.id)
    return {
      data: {
        shipment: options.shipment ? shipmentJson(options.shipment) : null,
        settings: settingsJson(options.settings),
        accounts: options.accounts.map(accountJson),
        account_id: options.accountId,
        // The booking form chooses an address; it has no use for the pin.
        pickup_addresses: addresses.map((address) => ({
          ...pickupAddressJson(address),
          location: undefined,
        })),
        services: options.services,
        branches_required: options.branchesRequired,
        assigned_branches_available: options.assignedBranchesAvailable,
        origin_branches: options.originBranches.map(branchJson),
        destination_branches: options.destinationBranches.map(branchJson),
        branches: options.allBranches.map(branchJson),
      },
    }
  }

  // bookCourierShipment ⚷
  async book(ctx: HttpContext) {
    this.#guards(ctx)
    assertKnownMembers(ctx.request.body(), BOOKING_MEMBERS)
    const input = await ctx.request.validateUsing(bookCourierShipmentValidator)
    const result = await bookCourierShipment(
      {
        shopId: ctx.shop.id,
        shopOrderNumber: ctx.params.shopOrderNumber,
        accountId: input.account_id,
        pickupAddressId: input.pickup_address_id,
        serviceCode: input.service_code,
        originBranchId: input.origin_branch_id ?? null,
        destinationBranchId: input.destination_branch_id ?? null,
      },
      {
        actor: sellerActor(ctx),
        idempotency: idempotencyScope(ctx, 'bookCourierShipment', input),
        present: (shipment) => ({ data: shipmentJson(shipment) }),
      }
    )
    return sendIdempotent(ctx, result)
  }

  // cancelCourierBooking ⚷
  async cancel(ctx: HttpContext) {
    this.#guards(ctx)
    assertKnownMembers(ctx.request.body(), CANCEL_MEMBERS)
    const input = await ctx.request.validateUsing(cancelCourierBookingValidator)
    const result = await cancelCourierBooking(
      {
        shopId: ctx.shop.id,
        shopOrderNumber: ctx.params.shopOrderNumber,
        reason: input.reason ?? null,
      },
      {
        actor: sellerActor(ctx),
        idempotency: idempotencyScope(ctx, 'cancelCourierBooking', input),
        present: (shipment) => ({ data: shipmentJson(shipment) }),
      }
    )
    return sendIdempotent(ctx, result)
  }

  // recordCourierCancellation ⚷
  async recordCancellation(ctx: HttpContext) {
    this.#guards(ctx)
    assertKnownMembers(ctx.request.body(), CANCELLATION_MEMBERS)
    const input = await ctx.request.validateUsing(recordCourierCancellationValidator)
    const result = await recordCourierCancellation(
      {
        shopId: ctx.shop.id,
        shopOrderNumber: ctx.params.shopOrderNumber,
        outcome: input.outcome,
        requestedBy: input.requested_by,
      },
      {
        actor: sellerActor(ctx),
        idempotency: idempotencyScope(ctx, 'recordCourierCancellation', input),
        present: (shipment) => ({ data: shipmentJson(shipment) }),
      }
    )
    return sendIdempotent(ctx, result)
  }

  #guards(ctx: HttpContext) {
    assertShopPermission(ctx.shop, 'shop.orders.process')
    assertShopGate(ctx.shop, 'orders_process')
  }
}
