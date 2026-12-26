/* eslint-disable prettier/prettier */
/// <reference path="../manifest.d.ts" />

import type { ExtractBody, ExtractErrorResponse, ExtractQuery, ExtractQueryForGet, ExtractResponse } from '@tuyau/core/types'
import type { InferInput, SimpleError } from '@vinejs/vine/types'

export type ParamValue = string | number | bigint | boolean

export interface Registry {
  'drive.fs.serve': {
    methods: ["GET","HEAD"]
    pattern: '/uploads/*'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { '*': ParamValue[] }
      query: {}
      response: unknown
      errorResponse: unknown
    }
  }
  'signUp': {
    methods: ["POST"]
    pattern: '/api/v1/auth/signup'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/identity/sign_up').signUpValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/identity/sign_up').signUpValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/auth/identity/registration_controller').default['signUp']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/auth/identity/registration_controller').default['signUp']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'logIn': {
    methods: ["POST"]
    pattern: '/api/v1/auth/session'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/identity/log_in').logInValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/identity/log_in').logInValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/auth/identity/session_controller').default['logIn']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/auth/identity/session_controller').default['logIn']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'logOut': {
    methods: ["DELETE"]
    pattern: '/api/v1/auth/session'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/auth/identity/session_controller').default['logOut']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/auth/identity/session_controller').default['logOut']>>>
    }
  }
  'verifyMfaChallenge': {
    methods: ["POST"]
    pattern: '/api/v1/auth/mfa/challenge'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/identity/mfa').verifyMfaChallengeValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/identity/mfa').verifyMfaChallengeValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/auth/identity/mfa_controller').default['verifyMfaChallenge']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/auth/identity/mfa_controller').default['verifyMfaChallenge']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'resendEmailVerification': {
    methods: ["POST"]
    pattern: '/api/v1/auth/email-verification'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/auth/identity/registration_controller').default['resendEmailVerification']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/auth/identity/registration_controller').default['resendEmailVerification']>>>
    }
  }
  'confirmEmail': {
    methods: ["POST"]
    pattern: '/api/v1/auth/email-verification/confirm'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/identity/confirm_email').confirmEmailValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/identity/confirm_email').confirmEmailValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/auth/identity/registration_controller').default['confirmEmail']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/auth/identity/registration_controller').default['confirmEmail']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'requestPasswordReset': {
    methods: ["POST"]
    pattern: '/api/v1/auth/password-reset'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/identity/request_password_reset').requestPasswordResetValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/identity/request_password_reset').requestPasswordResetValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/auth/identity/password_controller').default['requestPasswordReset']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/auth/identity/password_controller').default['requestPasswordReset']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'resetPassword': {
    methods: ["POST"]
    pattern: '/api/v1/auth/password-reset/confirm'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/identity/reset_password').resetPasswordValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/identity/reset_password').resetPasswordValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/auth/identity/password_controller').default['resetPassword']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/auth/identity/password_controller').default['resetPassword']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'getMe': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/me'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/auth/identity/me_controller').default['getMe']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/auth/identity/me_controller').default['getMe']>>>
    }
  }
  'updateMe': {
    methods: ["PATCH"]
    pattern: '/api/v1/me'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/identity/update_me').updateMeValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/identity/update_me').updateMeValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/auth/identity/me_controller').default['updateMe']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/auth/identity/me_controller').default['updateMe']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'requestAccountDeletion': {
    methods: ["POST"]
    pattern: '/api/v1/me/deletion-request'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/identity/request_account_deletion').requestAccountDeletionValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/identity/request_account_deletion').requestAccountDeletionValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/auth/identity/me_controller').default['requestAccountDeletion']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/auth/identity/me_controller').default['requestAccountDeletion']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'changePassword': {
    methods: ["POST"]
    pattern: '/api/v1/me/password'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/identity/change_password').changePasswordValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/identity/change_password').changePasswordValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/auth/identity/password_controller').default['changePassword']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/auth/identity/password_controller').default['changePassword']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'revokeAllSessions': {
    methods: ["POST"]
    pattern: '/api/v1/me/sessions/revoke-all'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/auth/identity/session_controller').default['revokeAllSessions']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/auth/identity/session_controller').default['revokeAllSessions']>>>
    }
  }
  'startTotpEnrollment': {
    methods: ["POST"]
    pattern: '/api/v1/me/mfa/totp'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/identity/mfa').startTotpEnrollmentValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/identity/mfa').startTotpEnrollmentValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/auth/identity/mfa_controller').default['startTotpEnrollment']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/auth/identity/mfa_controller').default['startTotpEnrollment']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'confirmTotpEnrollment': {
    methods: ["POST"]
    pattern: '/api/v1/me/mfa/totp/confirm'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/identity/mfa').confirmTotpEnrollmentValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/identity/mfa').confirmTotpEnrollmentValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/auth/identity/mfa_controller').default['confirmTotpEnrollment']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/auth/identity/mfa_controller').default['confirmTotpEnrollment']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'listProvinces': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/locations/provinces'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/public/logistics/locations_controller').default['listProvinces']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/public/logistics/locations_controller').default['listProvinces']>>>
    }
  }
  'listDistricts': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/locations/districts'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: ExtractQueryForGet<InferInput<(typeof import('#validators/logistics/locations').listDistrictsValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/public/logistics/locations_controller').default['listDistricts']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/public/logistics/locations_controller').default['listDistricts']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'listLocalLevels': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/locations/local-levels'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: ExtractQueryForGet<InferInput<(typeof import('#validators/logistics/locations').listLocalLevelsValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/public/logistics/locations_controller').default['listLocalLevels']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/public/logistics/locations_controller').default['listLocalLevels']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'lookUpAddress': {
    methods: ["POST"]
    pattern: '/api/v1/locations/address-lookup'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/logistics/locations').lookUpAddressValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/logistics/locations').lookUpAddressValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/public/logistics/locations_controller').default['lookUpAddress']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/public/logistics/locations_controller').default['lookUpAddress']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'searchPlaces': {
    methods: ["POST"]
    pattern: '/api/v1/locations/place-search'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/logistics/locations').searchPlacesValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/logistics/locations').searchPlacesValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/public/logistics/locations_controller').default['searchPlaces']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/public/logistics/locations_controller').default['searchPlaces']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'listCategories': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/catalog/categories'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/public/catalog/catalog_controller').default['listCategories']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/public/catalog/catalog_controller').default['listCategories']>>>
    }
  }
  'listAttributes': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/catalog/attributes'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: ExtractQueryForGet<InferInput<(typeof import('#validators/catalog/storefront').listAttributesValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/public/catalog/catalog_controller').default['listAttributes']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/public/catalog/catalog_controller').default['listAttributes']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'listProducts': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/catalog/products'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/public/catalog/catalog_controller').default['listProducts']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/public/catalog/catalog_controller').default['listProducts']>>>
    }
  }
  'getProduct': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/catalog/products/:publicId'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { publicId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/public/catalog/catalog_controller').default['getProduct']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/public/catalog/catalog_controller').default['getProduct']>>>
    }
  }
  'getPublicShop': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/shops/:shopSlug'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { shopSlug: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/public/shops/shops_controller').default['getPublicShop']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/public/shops/shops_controller').default['getPublicShop']>>>
    }
  }
  'listAddresses': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/me/addresses'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/identity/addresses_controller').default['listAddresses']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/identity/addresses_controller').default['listAddresses']>>>
    }
  }
  'createAddress': {
    methods: ["POST"]
    pattern: '/api/v1/me/addresses'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/identity/address').createAddressValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/identity/address').createAddressValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/identity/addresses_controller').default['createAddress']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/identity/addresses_controller').default['createAddress']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'updateAddress': {
    methods: ["PATCH"]
    pattern: '/api/v1/me/addresses/:addressId'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/identity/address').updateAddressValidator)>>
      paramsTuple: [ParamValue]
      params: { addressId: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/identity/address').updateAddressValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/identity/addresses_controller').default['updateAddress']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/identity/addresses_controller').default['updateAddress']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'deleteAddress': {
    methods: ["DELETE"]
    pattern: '/api/v1/me/addresses/:addressId'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { addressId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/identity/addresses_controller').default['deleteAddress']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/identity/addresses_controller').default['deleteAddress']>>>
    }
  }
  'listMyOrders': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/me/orders'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/orders/my_orders_controller').default['listMyOrders']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/orders/my_orders_controller').default['listMyOrders']>>>
    }
  }
  'getMyOrder': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/me/orders/:orderNumber'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { orderNumber: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/orders/my_orders_controller').default['getMyOrder']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/orders/my_orders_controller').default['getMyOrder']>>>
    }
  }
  'cancelMyShopOrder': {
    methods: ["POST"]
    pattern: '/api/v1/me/orders/:orderNumber/shop-orders/:shopOrderNumber/cancel'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/orders/cancel_shop_order').cancelMyShopOrderValidator)>>
      paramsTuple: [ParamValue, ParamValue]
      params: { orderNumber: ParamValue; shopOrderNumber: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/orders/cancel_shop_order').cancelMyShopOrderValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/orders/my_orders_controller').default['cancelMyShopOrder']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/orders/my_orders_controller').default['cancelMyShopOrder']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'getCart': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/cart'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/cart/cart_controller').default['getCart']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/cart/cart_controller').default['getCart']>>>
    }
  }
  'addCartItem': {
    methods: ["POST"]
    pattern: '/api/v1/cart/items'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/cart/cart').addCartItemValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/cart/cart').addCartItemValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/cart/cart_controller').default['addCartItem']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/cart/cart_controller').default['addCartItem']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'updateCartItem': {
    methods: ["PATCH"]
    pattern: '/api/v1/cart/items/:cartItemId'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/cart/cart').updateCartItemValidator)>>
      paramsTuple: [ParamValue]
      params: { cartItemId: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/cart/cart').updateCartItemValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/cart/cart_controller').default['updateCartItem']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/cart/cart_controller').default['updateCartItem']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'removeCartItem': {
    methods: ["DELETE"]
    pattern: '/api/v1/cart/items/:cartItemId'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { cartItemId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/cart/cart_controller').default['removeCartItem']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/cart/cart_controller').default['removeCartItem']>>>
    }
  }
  'quoteCheckout': {
    methods: ["POST"]
    pattern: '/api/v1/checkout/quote'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/checkout/quote_checkout').quoteCheckoutValidator)>|InferInput<(typeof import('#validators/checkout/quote_checkout').quoteGuestCheckoutValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/checkout/quote_checkout').quoteCheckoutValidator)>|InferInput<(typeof import('#validators/checkout/quote_checkout').quoteGuestCheckoutValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/checkout/checkout_controller').default['quoteCheckout']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/checkout/checkout_controller').default['quoteCheckout']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'placeOrder': {
    methods: ["POST"]
    pattern: '/api/v1/checkout/orders'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/checkout/place_order').placeOrderValidator)>|InferInput<(typeof import('#validators/checkout/place_order').placeOrderGuestValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/checkout/place_order').placeOrderValidator)>|InferInput<(typeof import('#validators/checkout/place_order').placeOrderGuestValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/checkout/checkout_controller').default['placeOrder']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/checkout/checkout_controller').default['placeOrder']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'lookupOrder': {
    methods: ["POST"]
    pattern: '/api/v1/orders/lookup'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/orders/lookup_order').lookupOrderValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/orders/lookup_order').lookupOrderValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/orders/order_lookup_controller').default['lookupOrder']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/orders/order_lookup_controller').default['lookupOrder']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'cancelTrackedShopOrder': {
    methods: ["POST"]
    pattern: '/api/v1/orders/:orderNumber/shop-orders/:shopOrderNumber/cancel'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/orders/cancel_shop_order').cancelTrackedShopOrderValidator)>>
      paramsTuple: [ParamValue, ParamValue]
      params: { orderNumber: ParamValue; shopOrderNumber: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/orders/cancel_shop_order').cancelTrackedShopOrderValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/orders/tracked_orders_controller').default['cancelTrackedShopOrder']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/orders/tracked_orders_controller').default['cancelTrackedShopOrder']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'startConversation': {
    methods: ["POST"]
    pattern: '/api/v1/conversations'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/messaging/conversation_validators').startConversationValidator)>|InferInput<(typeof import('#validators/messaging/conversation_validators').startConversationGuestValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/messaging/conversation_validators').startConversationValidator)>|InferInput<(typeof import('#validators/messaging/conversation_validators').startConversationGuestValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/messaging/conversations_controller').default['startConversation']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/messaging/conversations_controller').default['startConversation']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'requestChatCode': {
    methods: ["POST"]
    pattern: '/api/v1/conversations/code'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/messaging/chat_code_validators').requestChatCodeValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/messaging/chat_code_validators').requestChatCodeValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/messaging/chat_codes_controller').default['requestChatCode']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/messaging/chat_codes_controller').default['requestChatCode']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'verifyChatCode': {
    methods: ["POST"]
    pattern: '/api/v1/conversations/code/verify'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/messaging/chat_code_validators').verifyChatCodeValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/messaging/chat_code_validators').verifyChatCodeValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/messaging/chat_codes_controller').default['verifyChatCode']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/messaging/chat_codes_controller').default['verifyChatCode']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'openChatLink': {
    methods: ["POST"]
    pattern: '/api/v1/conversations/open'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/messaging/chat_link_validators').openChatLinkValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/messaging/chat_link_validators').openChatLinkValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/messaging/chat_links_controller').default['openChatLink']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/messaging/chat_links_controller').default['openChatLink']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'setChatEmails': {
    methods: ["POST"]
    pattern: '/api/v1/conversations/emails'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/messaging/chat_link_validators').setChatEmailsValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/messaging/chat_link_validators').setChatEmailsValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/messaging/chat_links_controller').default['setChatEmails']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/messaging/chat_links_controller').default['setChatEmails']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'closeGuestChats': {
    methods: ["DELETE"]
    pattern: '/api/v1/conversations/browser'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/messaging/conversations_controller').default['closeGuestChats']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/messaging/conversations_controller').default['closeGuestChats']>>>
    }
  }
  'sendMessage': {
    methods: ["POST"]
    pattern: '/api/v1/conversations/:conversationId/messages'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/messaging/conversation_validators').sendMessageValidator)>>
      paramsTuple: [ParamValue]
      params: { conversationId: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/messaging/conversation_validators').sendMessageValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/messaging/conversations_controller').default['sendMessage']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/messaging/conversations_controller').default['sendMessage']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'listMyConversations': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/conversations'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/messaging/conversations_controller').default['listMyConversations']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/messaging/conversations_controller').default['listMyConversations']>>>
    }
  }
  'listConversationMessages': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/conversations/:conversationId/messages'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { conversationId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/messaging/conversations_controller').default['listConversationMessages']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/messaging/conversations_controller').default['listConversationMessages']>>>
    }
  }
  'markConversationRead': {
    methods: ["POST"]
    pattern: '/api/v1/conversations/:conversationId/read'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/messaging/conversation_validators').markReadValidator)>>
      paramsTuple: [ParamValue]
      params: { conversationId: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/messaging/conversation_validators').markReadValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/messaging/conversations_controller').default['markConversationRead']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/messaging/conversations_controller').default['markConversationRead']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'blockConversation': {
    methods: ["POST"]
    pattern: '/api/v1/conversations/:conversationId/block'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { conversationId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/messaging/conversations_controller').default['blockConversation']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/messaging/conversations_controller').default['blockConversation']>>>
    }
  }
  'unblockConversation': {
    methods: ["DELETE"]
    pattern: '/api/v1/conversations/:conversationId/block'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { conversationId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/messaging/conversations_controller').default['unblockConversation']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/messaging/conversations_controller').default['unblockConversation']>>>
    }
  }
  'setConversationEmails': {
    methods: ["POST"]
    pattern: '/api/v1/conversations/:conversationId/emails'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/messaging/conversation_validators').setEmailsStoppedValidator)>>
      paramsTuple: [ParamValue]
      params: { conversationId: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/messaging/conversation_validators').setEmailsStoppedValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/messaging/conversations_controller').default['setConversationEmails']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/messaging/conversations_controller').default['setConversationEmails']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'createChatPhoto': {
    methods: ["POST"]
    pattern: '/api/v1/conversations/:conversationId/photos'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/messaging/chat_photo_validators').createChatPhotoValidator)>>
      paramsTuple: [ParamValue]
      params: { conversationId: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/messaging/chat_photo_validators').createChatPhotoValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/messaging/chat_photos_controller').default['createChatPhoto']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/messaging/chat_photos_controller').default['createChatPhoto']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'getChatPhoto': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/conversations/:conversationId/photos/:photoId'
    types: {
      body: {}
      paramsTuple: [ParamValue, ParamValue]
      params: { conversationId: ParamValue; photoId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/messaging/chat_photos_controller').default['getChatPhoto']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/messaging/chat_photos_controller').default['getChatPhoto']>>>
    }
  }
  'completeChatPhoto': {
    methods: ["POST"]
    pattern: '/api/v1/conversations/:conversationId/photos/:photoId/complete'
    types: {
      body: {}
      paramsTuple: [ParamValue, ParamValue]
      params: { conversationId: ParamValue; photoId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/messaging/chat_photos_controller').default['completeChatPhoto']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/messaging/chat_photos_controller').default['completeChatPhoto']>>>
    }
  }
  'viewChatPhoto': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/conversations/:conversationId/photos/:photoId/:size'
    types: {
      body: {}
      paramsTuple: [ParamValue, ParamValue, ParamValue]
      params: { conversationId: ParamValue; photoId: ParamValue; size: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/messaging/chat_photos_controller').default['viewChatPhoto']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/customer/messaging/chat_photos_controller').default['viewChatPhoto']>>>
    }
  }
  'listMyShops': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/seller/shops'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/shops/shops_controller').default['listMyShops']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/shops/shops_controller').default['listMyShops']>>>
    }
  }
  'getSellerShop': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/seller/shops/:shopSlug'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { shopSlug: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/shops/shops_controller').default['getSellerShop']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/shops/shops_controller').default['getSellerShop']>>>
    }
  }
  'updateShopProfile': {
    methods: ["PATCH"]
    pattern: '/api/v1/seller/shops/:shopSlug'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/shops/update_shop_profile').updateShopProfileValidator)>>
      paramsTuple: [ParamValue]
      params: { shopSlug: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/shops/update_shop_profile').updateShopProfileValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/shops/shops_controller').default['updateShopProfile']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/shops/shops_controller').default['updateShopProfile']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'updateStorefront': {
    methods: ["PATCH"]
    pattern: '/api/v1/seller/shops/:shopSlug/storefront'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/shops/update_storefront').updateStorefrontValidator)>>
      paramsTuple: [ParamValue]
      params: { shopSlug: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/shops/update_storefront').updateStorefrontValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/shops/shops_controller').default['updateStorefront']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/shops/shops_controller').default['updateStorefront']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'getShopShipping': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/seller/shops/:shopSlug/shipping'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { shopSlug: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/shops/shipping_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/shops/shipping_controller').default['show']>>>
    }
  }
  'replaceShopShipping': {
    methods: ["PUT"]
    pattern: '/api/v1/seller/shops/:shopSlug/shipping'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/shops/replace_shop_shipping').replaceShopShippingValidator)>>
      paramsTuple: [ParamValue]
      params: { shopSlug: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/shops/replace_shop_shipping').replaceShopShippingValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/shops/shipping_controller').default['replace']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/shops/shipping_controller').default['replace']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'listShopProducts': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/seller/shops/:shopSlug/products'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { shopSlug: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/catalog/products_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/catalog/products_controller').default['index']>>>
    }
  }
  'createProduct': {
    methods: ["POST"]
    pattern: '/api/v1/seller/shops/:shopSlug/products'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/catalog/products').createProductValidator)>>
      paramsTuple: [ParamValue]
      params: { shopSlug: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/catalog/products').createProductValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/catalog/products_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/catalog/products_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'getShopProduct': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/seller/shops/:shopSlug/products/:productId'
    types: {
      body: {}
      paramsTuple: [ParamValue, ParamValue]
      params: { shopSlug: ParamValue; productId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/catalog/products_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/catalog/products_controller').default['show']>>>
    }
  }
  'updateProduct': {
    methods: ["PATCH"]
    pattern: '/api/v1/seller/shops/:shopSlug/products/:productId'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/catalog/products').updateProductValidator)>>
      paramsTuple: [ParamValue, ParamValue]
      params: { shopSlug: ParamValue; productId: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/catalog/products').updateProductValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/catalog/products_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/catalog/products_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'replaceProductVariants': {
    methods: ["PUT"]
    pattern: '/api/v1/seller/shops/:shopSlug/products/:productId/variants'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/catalog/variants').replaceProductVariantsValidator)>>
      paramsTuple: [ParamValue, ParamValue]
      params: { shopSlug: ParamValue; productId: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/catalog/variants').replaceProductVariantsValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/catalog/products_controller').default['replaceVariants']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/catalog/products_controller').default['replaceVariants']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'replaceProductMedia': {
    methods: ["PUT"]
    pattern: '/api/v1/seller/shops/:shopSlug/products/:productId/media'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/catalog/media').replaceProductMediaValidator)>>
      paramsTuple: [ParamValue, ParamValue]
      params: { shopSlug: ParamValue; productId: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/catalog/media').replaceProductMediaValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/catalog/products_controller').default['replaceMedia']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/catalog/products_controller').default['replaceMedia']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'publishProduct': {
    methods: ["POST"]
    pattern: '/api/v1/seller/shops/:shopSlug/products/:productId/publish'
    types: {
      body: {}
      paramsTuple: [ParamValue, ParamValue]
      params: { shopSlug: ParamValue; productId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/catalog/products_controller').default['publish']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/catalog/products_controller').default['publish']>>>
    }
  }
  'unpublishProduct': {
    methods: ["POST"]
    pattern: '/api/v1/seller/shops/:shopSlug/products/:productId/unpublish'
    types: {
      body: {}
      paramsTuple: [ParamValue, ParamValue]
      params: { shopSlug: ParamValue; productId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/catalog/products_controller').default['unpublish']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/catalog/products_controller').default['unpublish']>>>
    }
  }
  'archiveProduct': {
    methods: ["POST"]
    pattern: '/api/v1/seller/shops/:shopSlug/products/:productId/archive'
    types: {
      body: {}
      paramsTuple: [ParamValue, ParamValue]
      params: { shopSlug: ParamValue; productId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/catalog/products_controller').default['archive']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/catalog/products_controller').default['archive']>>>
    }
  }
  'restoreProduct': {
    methods: ["POST"]
    pattern: '/api/v1/seller/shops/:shopSlug/products/:productId/restore'
    types: {
      body: {}
      paramsTuple: [ParamValue, ParamValue]
      params: { shopSlug: ParamValue; productId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/catalog/products_controller').default['restore']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/catalog/products_controller').default['restore']>>>
    }
  }
  'listInventory': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/seller/shops/:shopSlug/inventory'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { shopSlug: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/inventory/inventory_items_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/inventory/inventory_items_controller').default['index']>>>
    }
  }
  'setLowStockThreshold': {
    methods: ["PUT"]
    pattern: '/api/v1/seller/shops/:shopSlug/inventory/low-stock-threshold'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/inventory/set_low_stock_threshold').setLowStockThresholdValidator)>>
      paramsTuple: [ParamValue]
      params: { shopSlug: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/inventory/set_low_stock_threshold').setLowStockThresholdValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/inventory/inventory_items_controller').default['replaceThreshold']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/inventory/inventory_items_controller').default['replaceThreshold']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'adjustInventory': {
    methods: ["POST"]
    pattern: '/api/v1/seller/shops/:shopSlug/inventory/:variantId/adjustments'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/inventory/adjust_inventory').adjustInventoryValidator)>>
      paramsTuple: [ParamValue, ParamValue]
      params: { shopSlug: ParamValue; variantId: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/inventory/adjust_inventory').adjustInventoryValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/inventory/inventory_items_controller').default['adjust']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/inventory/inventory_items_controller').default['adjust']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'stocktakeInventory': {
    methods: ["POST"]
    pattern: '/api/v1/seller/shops/:shopSlug/inventory/:variantId/stocktake'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/inventory/stocktake_inventory').stocktakeInventoryValidator)>>
      paramsTuple: [ParamValue, ParamValue]
      params: { shopSlug: ParamValue; variantId: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/inventory/stocktake_inventory').stocktakeInventoryValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/inventory/inventory_items_controller').default['stocktake']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/inventory/inventory_items_controller').default['stocktake']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'createMediaUpload': {
    methods: ["POST"]
    pattern: '/api/v1/seller/shops/:shopSlug/media/uploads'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/media/create_media_upload').createMediaUploadValidator)>>
      paramsTuple: [ParamValue]
      params: { shopSlug: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/media/create_media_upload').createMediaUploadValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/media/media_uploads_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/media/media_uploads_controller').default['store']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'completeMediaUpload': {
    methods: ["POST"]
    pattern: '/api/v1/seller/shops/:shopSlug/media/:mediaAssetId/complete'
    types: {
      body: {}
      paramsTuple: [ParamValue, ParamValue]
      params: { shopSlug: ParamValue; mediaAssetId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/media/media_uploads_controller').default['complete']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/media/media_uploads_controller').default['complete']>>>
    }
  }
  'getMediaUpload': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/seller/shops/:shopSlug/media/:mediaAssetId'
    types: {
      body: {}
      paramsTuple: [ParamValue, ParamValue]
      params: { shopSlug: ParamValue; mediaAssetId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/media/media_uploads_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/media/media_uploads_controller').default['show']>>>
    }
  }
  'listShopOrders': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/seller/shops/:shopSlug/orders'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { shopSlug: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/orders/shop_orders_controller').default['listShopOrders']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/orders/shop_orders_controller').default['listShopOrders']>>>
    }
  }
  'listShopParcels': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/seller/shops/:shopSlug/parcels'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { shopSlug: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/orders/shop_orders_controller').default['listShopParcels']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/orders/shop_orders_controller').default['listShopParcels']>>>
    }
  }
  'exportShopSales': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/seller/shops/:shopSlug/reports/sales.csv'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { shopSlug: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/orders/shop_reports_controller').default['exportShopSales']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/orders/shop_reports_controller').default['exportShopSales']>>>
    }
  }
  'exportShopCash': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/seller/shops/:shopSlug/reports/cash.csv'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { shopSlug: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/orders/shop_reports_controller').default['exportShopCash']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/orders/shop_reports_controller').default['exportShopCash']>>>
    }
  }
  'getShopOrder': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/seller/shops/:shopSlug/orders/:shopOrderNumber'
    types: {
      body: {}
      paramsTuple: [ParamValue, ParamValue]
      params: { shopSlug: ParamValue; shopOrderNumber: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/orders/shop_orders_controller').default['getShopOrder']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/orders/shop_orders_controller').default['getShopOrder']>>>
    }
  }
  'acceptShopOrder': {
    methods: ["POST"]
    pattern: '/api/v1/seller/shops/:shopSlug/orders/:shopOrderNumber/accept'
    types: {
      body: {}
      paramsTuple: [ParamValue, ParamValue]
      params: { shopSlug: ParamValue; shopOrderNumber: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/orders/shop_orders_controller').default['acceptShopOrder']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/orders/shop_orders_controller').default['acceptShopOrder']>>>
    }
  }
  'rejectShopOrder': {
    methods: ["POST"]
    pattern: '/api/v1/seller/shops/:shopSlug/orders/:shopOrderNumber/reject'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/seller/orders').rejectShopOrderValidator)>>
      paramsTuple: [ParamValue, ParamValue]
      params: { shopSlug: ParamValue; shopOrderNumber: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/seller/orders').rejectShopOrderValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/orders/shop_orders_controller').default['rejectShopOrder']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/orders/shop_orders_controller').default['rejectShopOrder']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'recordPhoneConfirmation': {
    methods: ["POST"]
    pattern: '/api/v1/seller/shops/:shopSlug/orders/:shopOrderNumber/phone-confirmation'
    types: {
      body: {}
      paramsTuple: [ParamValue, ParamValue]
      params: { shopSlug: ParamValue; shopOrderNumber: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/orders/shop_orders_controller').default['recordPhoneConfirmation']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/orders/shop_orders_controller').default['recordPhoneConfirmation']>>>
    }
  }
  'listShopOrderComments': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/seller/shops/:shopSlug/orders/:shopOrderNumber/comments'
    types: {
      body: {}
      paramsTuple: [ParamValue, ParamValue]
      params: { shopSlug: ParamValue; shopOrderNumber: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/orders/shop_orders_controller').default['listShopOrderComments']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/orders/shop_orders_controller').default['listShopOrderComments']>>>
    }
  }
  'addShopOrderComment': {
    methods: ["POST"]
    pattern: '/api/v1/seller/shops/:shopSlug/orders/:shopOrderNumber/comments'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/seller/orders').addShopOrderCommentValidator)>>
      paramsTuple: [ParamValue, ParamValue]
      params: { shopSlug: ParamValue; shopOrderNumber: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/seller/orders').addShopOrderCommentValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/orders/shop_orders_controller').default['addShopOrderComment']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/orders/shop_orders_controller').default['addShopOrderComment']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'recordFulfillmentEvent': {
    methods: ["POST"]
    pattern: '/api/v1/seller/shops/:shopSlug/orders/:shopOrderNumber/fulfillment-events'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/seller/orders').recordFulfillmentEventValidator)>>
      paramsTuple: [ParamValue, ParamValue]
      params: { shopSlug: ParamValue; shopOrderNumber: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/seller/orders').recordFulfillmentEventValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/orders/shop_orders_controller').default['recordFulfillmentEvent']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/orders/shop_orders_controller').default['recordFulfillmentEvent']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'recordCodCollection': {
    methods: ["POST"]
    pattern: '/api/v1/seller/shops/:shopSlug/orders/:shopOrderNumber/cod-collection'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/seller/orders').recordCodCollectionValidator)>>
      paramsTuple: [ParamValue, ParamValue]
      params: { shopSlug: ParamValue; shopOrderNumber: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/seller/orders').recordCodCollectionValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/orders/shop_orders_controller').default['recordCodCollection']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/orders/shop_orders_controller').default['recordCodCollection']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'listShopConversations': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/seller/shops/:shopSlug/conversations'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { shopSlug: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/messaging/shop_conversations_controller').default['listShopConversations']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/messaging/shop_conversations_controller').default['listShopConversations']>>>
    }
  }
  'listShopConversationMessages': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/seller/shops/:shopSlug/conversations/:conversationId/messages'
    types: {
      body: {}
      paramsTuple: [ParamValue, ParamValue]
      params: { shopSlug: ParamValue; conversationId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/messaging/shop_conversations_controller').default['listShopConversationMessages']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/messaging/shop_conversations_controller').default['listShopConversationMessages']>>>
    }
  }
  'sendShopMessage': {
    methods: ["POST"]
    pattern: '/api/v1/seller/shops/:shopSlug/conversations/:conversationId/messages'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/messaging/conversation_validators').sendMessageValidator)>>
      paramsTuple: [ParamValue, ParamValue]
      params: { shopSlug: ParamValue; conversationId: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/messaging/conversation_validators').sendMessageValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/messaging/shop_conversations_controller').default['sendShopMessage']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/messaging/shop_conversations_controller').default['sendShopMessage']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'markShopConversationRead': {
    methods: ["POST"]
    pattern: '/api/v1/seller/shops/:shopSlug/conversations/:conversationId/read'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/messaging/conversation_validators').markReadValidator)>>
      paramsTuple: [ParamValue, ParamValue]
      params: { shopSlug: ParamValue; conversationId: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/messaging/conversation_validators').markReadValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/messaging/shop_conversations_controller').default['markShopConversationRead']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/messaging/shop_conversations_controller').default['markShopConversationRead']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'blockShopConversation': {
    methods: ["POST"]
    pattern: '/api/v1/seller/shops/:shopSlug/conversations/:conversationId/block'
    types: {
      body: {}
      paramsTuple: [ParamValue, ParamValue]
      params: { shopSlug: ParamValue; conversationId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/messaging/shop_conversations_controller').default['blockShopConversation']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/messaging/shop_conversations_controller').default['blockShopConversation']>>>
    }
  }
  'unblockShopConversation': {
    methods: ["DELETE"]
    pattern: '/api/v1/seller/shops/:shopSlug/conversations/:conversationId/block'
    types: {
      body: {}
      paramsTuple: [ParamValue, ParamValue]
      params: { shopSlug: ParamValue; conversationId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/messaging/shop_conversations_controller').default['unblockShopConversation']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/messaging/shop_conversations_controller').default['unblockShopConversation']>>>
    }
  }
  'markShopConversationUnread': {
    methods: ["POST"]
    pattern: '/api/v1/seller/shops/:shopSlug/conversations/:conversationId/unread'
    types: {
      body: {}
      paramsTuple: [ParamValue, ParamValue]
      params: { shopSlug: ParamValue; conversationId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/messaging/shop_conversations_controller').default['markShopConversationUnread']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/messaging/shop_conversations_controller').default['markShopConversationUnread']>>>
    }
  }
  'setShopChatEmails': {
    methods: ["POST"]
    pattern: '/api/v1/seller/shops/:shopSlug/conversations/emails'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/messaging/conversation_validators').setEmailsStoppedValidator)>>
      paramsTuple: [ParamValue]
      params: { shopSlug: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/messaging/conversation_validators').setEmailsStoppedValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/messaging/shop_conversations_controller').default['setShopChatEmails']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/messaging/shop_conversations_controller').default['setShopChatEmails']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'createShopChatPhoto': {
    methods: ["POST"]
    pattern: '/api/v1/seller/shops/:shopSlug/conversations/:conversationId/photos'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/messaging/chat_photo_validators').createChatPhotoValidator)>>
      paramsTuple: [ParamValue, ParamValue]
      params: { shopSlug: ParamValue; conversationId: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/messaging/chat_photo_validators').createChatPhotoValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/messaging/shop_chat_photos_controller').default['createShopChatPhoto']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/messaging/shop_chat_photos_controller').default['createShopChatPhoto']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'getShopChatPhoto': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/seller/shops/:shopSlug/conversations/:conversationId/photos/:photoId'
    types: {
      body: {}
      paramsTuple: [ParamValue, ParamValue, ParamValue]
      params: { shopSlug: ParamValue; conversationId: ParamValue; photoId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/messaging/shop_chat_photos_controller').default['getShopChatPhoto']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/messaging/shop_chat_photos_controller').default['getShopChatPhoto']>>>
    }
  }
  'completeShopChatPhoto': {
    methods: ["POST"]
    pattern: '/api/v1/seller/shops/:shopSlug/conversations/:conversationId/photos/:photoId/complete'
    types: {
      body: {}
      paramsTuple: [ParamValue, ParamValue, ParamValue]
      params: { shopSlug: ParamValue; conversationId: ParamValue; photoId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/messaging/shop_chat_photos_controller').default['completeShopChatPhoto']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/messaging/shop_chat_photos_controller').default['completeShopChatPhoto']>>>
    }
  }
  'viewShopChatPhoto': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/seller/shops/:shopSlug/conversations/:conversationId/photos/:photoId/:size'
    types: {
      body: {}
      paramsTuple: [ParamValue, ParamValue, ParamValue, ParamValue]
      params: { shopSlug: ParamValue; conversationId: ParamValue; photoId: ParamValue; size: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/messaging/shop_chat_photos_controller').default['viewShopChatPhoto']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/api/v1/seller/messaging/shop_chat_photos_controller').default['viewShopChatPhoto']>>>
    }
  }
  'getLogisticsSettings': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/seller/shops/:shopSlug/logistics'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { shopSlug: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/seller/logistics_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/seller/logistics_controller').default['show']>>>
    }
  }
  'replaceLogisticsSettings': {
    methods: ["PUT"]
    pattern: '/api/v1/seller/shops/:shopSlug/logistics'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/seller/logistics').replaceLogisticsSettingsValidator)>>
      paramsTuple: [ParamValue]
      params: { shopSlug: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/seller/logistics').replaceLogisticsSettingsValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/seller/logistics_controller').default['replace']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/seller/logistics_controller').default['replace']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'createShopCourierAccount': {
    methods: ["POST"]
    pattern: '/api/v1/seller/shops/:shopSlug/courier-accounts'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/seller/logistics').createShopCourierAccountValidator)>>
      paramsTuple: [ParamValue]
      params: { shopSlug: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/seller/logistics').createShopCourierAccountValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/seller/logistics_controller').default['createAccount']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/seller/logistics_controller').default['createAccount']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'rekeyShopCourierAccount': {
    methods: ["POST"]
    pattern: '/api/v1/seller/shops/:shopSlug/courier-accounts/:accountId/credentials'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/seller/logistics').rekeyShopCourierAccountValidator)>>
      paramsTuple: [ParamValue, ParamValue]
      params: { shopSlug: ParamValue; accountId: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/seller/logistics').rekeyShopCourierAccountValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/seller/logistics_controller').default['rekeyAccount']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/seller/logistics_controller').default['rekeyAccount']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'disableShopCourierAccount': {
    methods: ["POST"]
    pattern: '/api/v1/seller/shops/:shopSlug/courier-accounts/:accountId/disable'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/seller/logistics').disableShopCourierAccountValidator)>>
      paramsTuple: [ParamValue, ParamValue]
      params: { shopSlug: ParamValue; accountId: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/seller/logistics').disableShopCourierAccountValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/seller/logistics_controller').default['disableAccount']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/seller/logistics_controller').default['disableAccount']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'createPickupAddress': {
    methods: ["POST"]
    pattern: '/api/v1/seller/shops/:shopSlug/pickup-addresses'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/seller/logistics').createPickupAddressValidator)>>
      paramsTuple: [ParamValue]
      params: { shopSlug: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/seller/logistics').createPickupAddressValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/seller/logistics_controller').default['createPickupAddress']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/seller/logistics_controller').default['createPickupAddress']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'updatePickupAddress': {
    methods: ["PATCH"]
    pattern: '/api/v1/seller/shops/:shopSlug/pickup-addresses/:addressId'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/seller/logistics').updatePickupAddressValidator)>>
      paramsTuple: [ParamValue, ParamValue]
      params: { shopSlug: ParamValue; addressId: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/seller/logistics').updatePickupAddressValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/seller/logistics_controller').default['updatePickupAddress']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/seller/logistics_controller').default['updatePickupAddress']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'archivePickupAddress': {
    methods: ["DELETE"]
    pattern: '/api/v1/seller/shops/:shopSlug/pickup-addresses/:addressId'
    types: {
      body: {}
      paramsTuple: [ParamValue, ParamValue]
      params: { shopSlug: ParamValue; addressId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/seller/logistics_controller').default['archivePickupAddress']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/seller/logistics_controller').default['archivePickupAddress']>>>
    }
  }
  'getCourierBookingOptions': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/seller/shops/:shopSlug/orders/:shopOrderNumber/courier-booking-options'
    types: {
      body: {}
      paramsTuple: [ParamValue, ParamValue]
      params: { shopSlug: ParamValue; shopOrderNumber: ParamValue }
      query: ExtractQueryForGet<InferInput<(typeof import('#validators/seller/logistics').courierBookingOptionsValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/seller/courier_bookings_controller').default['options']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/seller/courier_bookings_controller').default['options']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'bookCourierShipment': {
    methods: ["POST"]
    pattern: '/api/v1/seller/shops/:shopSlug/orders/:shopOrderNumber/courier-booking'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/seller/logistics').bookCourierShipmentValidator)>>
      paramsTuple: [ParamValue, ParamValue]
      params: { shopSlug: ParamValue; shopOrderNumber: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/seller/logistics').bookCourierShipmentValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/seller/courier_bookings_controller').default['book']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/seller/courier_bookings_controller').default['book']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'cancelCourierBooking': {
    methods: ["POST"]
    pattern: '/api/v1/seller/shops/:shopSlug/orders/:shopOrderNumber/courier-booking/cancel'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/seller/logistics').cancelCourierBookingValidator)>>
      paramsTuple: [ParamValue, ParamValue]
      params: { shopSlug: ParamValue; shopOrderNumber: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/seller/logistics').cancelCourierBookingValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/seller/courier_bookings_controller').default['cancel']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/seller/courier_bookings_controller').default['cancel']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'recordCourierCancellation': {
    methods: ["POST"]
    pattern: '/api/v1/seller/shops/:shopSlug/orders/:shopOrderNumber/courier-booking/cancellation'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/seller/logistics').recordCourierCancellationValidator)>>
      paramsTuple: [ParamValue, ParamValue]
      params: { shopSlug: ParamValue; shopOrderNumber: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/seller/logistics').recordCourierCancellationValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/seller/courier_bookings_controller').default['recordCancellation']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/seller/courier_bookings_controller').default['recordCancellation']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'adminListLogisticsAccounts': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/admin/logistics/accounts'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/admin/logistics_controller').default['accounts']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/admin/logistics_controller').default['accounts']>>>
    }
  }
  'adminCreateLogisticsAccount': {
    methods: ["POST"]
    pattern: '/api/v1/admin/logistics/accounts'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/admin/logistics').createLogisticsAccountValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/admin/logistics').createLogisticsAccountValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/admin/logistics_controller').default['createAccount']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/admin/logistics_controller').default['createAccount']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'adminRekeyLogisticsAccount': {
    methods: ["POST"]
    pattern: '/api/v1/admin/logistics/accounts/:accountId/credentials'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/admin/logistics').rekeyLogisticsAccountValidator)>>
      paramsTuple: [ParamValue]
      params: { accountId: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/admin/logistics').rekeyLogisticsAccountValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/admin/logistics_controller').default['rekeyAccount']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/admin/logistics_controller').default['rekeyAccount']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'adminAllowShopOnLogisticsAccount': {
    methods: ["PUT"]
    pattern: '/api/v1/admin/logistics/accounts/:accountId/shops/:shopId'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/admin/logistics').shopLinkValidator)>>
      paramsTuple: [ParamValue, ParamValue]
      params: { accountId: ParamValue; shopId: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/admin/logistics').shopLinkValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/admin/logistics_controller').default['allowShop']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/admin/logistics_controller').default['allowShop']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'adminRemoveShopFromLogisticsAccount': {
    methods: ["DELETE"]
    pattern: '/api/v1/admin/logistics/accounts/:accountId/shops/:shopId'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/admin/logistics').shopLinkValidator)>>
      paramsTuple: [ParamValue, ParamValue]
      params: { accountId: ParamValue; shopId: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/admin/logistics').shopLinkValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/admin/logistics_controller').default['removeShop']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/admin/logistics_controller').default['removeShop']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'adminSetLogisticsAccountStatus': {
    methods: ["POST"]
    pattern: '/api/v1/admin/logistics/accounts/:accountId/status'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/admin/logistics').setLogisticsAccountStatusValidator)>>
      paramsTuple: [ParamValue]
      params: { accountId: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/admin/logistics').setLogisticsAccountStatusValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/admin/logistics_controller').default['setAccountStatus']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/admin/logistics_controller').default['setAccountStatus']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'adminSetShopLogisticsEnabled': {
    methods: ["PUT"]
    pattern: '/api/v1/admin/shops/:shopId/logistics-enabled'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/admin/logistics').setShopLogisticsEnabledValidator)>>
      paramsTuple: [ParamValue]
      params: { shopId: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/admin/logistics').setShopLogisticsEnabledValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/admin/logistics_controller').default['setShopEnabled']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/admin/logistics_controller').default['setShopEnabled']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'adminListLogisticsBranches': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/admin/logistics/branches'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/admin/logistics_controller').default['branches']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/admin/logistics_controller').default['branches']>>>
    }
  }
  'adminSyncLogisticsBranches': {
    methods: ["POST"]
    pattern: '/api/v1/admin/logistics/branches/sync'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/admin/logistics').syncBranchesValidator)>>
      paramsTuple: []
      params: {}
      query: ExtractQuery<InferInput<(typeof import('#validators/admin/logistics').syncBranchesValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/admin/logistics_controller').default['syncBranches']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/admin/logistics_controller').default['syncBranches']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'adminUpdateLogisticsBranch': {
    methods: ["PATCH"]
    pattern: '/api/v1/admin/logistics/branches/:branchId'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/admin/logistics').updateBranchValidator)>>
      paramsTuple: [ParamValue]
      params: { branchId: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/admin/logistics').updateBranchValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/admin/logistics_controller').default['updateBranch']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/admin/logistics_controller').default['updateBranch']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'adminListCourierBookings': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/admin/courier-bookings'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/admin/courier_bookings_controller').default['queue']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/admin/courier_bookings_controller').default['queue']>>>
    }
  }
  'adminResolveCourierBooking': {
    methods: ["POST"]
    pattern: '/api/v1/admin/shop-orders/:shopOrderNumber/courier-booking/resolution'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/admin/logistics').resolveCourierBookingValidator)>>
      paramsTuple: [ParamValue]
      params: { shopOrderNumber: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/admin/logistics').resolveCourierBookingValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/admin/courier_bookings_controller').default['resolve']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/admin/courier_bookings_controller').default['resolve']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'adminRefreshCourierStatus': {
    methods: ["POST"]
    pattern: '/api/v1/admin/shop-orders/:shopOrderNumber/courier-refresh'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { shopOrderNumber: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/admin/courier_bookings_controller').default['refresh']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/admin/courier_bookings_controller').default['refresh']>>>
    }
  }
  'adminListCourierEvents': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/admin/courier-events'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/admin/courier_bookings_controller').default['events']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/admin/courier_bookings_controller').default['events']>>>
    }
  }
  'adminResolveCourierEvent': {
    methods: ["POST"]
    pattern: '/api/v1/admin/courier-events/:courierEventId/resolution'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/admin/logistics').resolveCourierEventValidator)>>
      paramsTuple: [ParamValue]
      params: { courierEventId: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/admin/logistics').resolveCourierEventValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/admin/courier_bookings_controller').default['resolveEvent']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/admin/courier_bookings_controller').default['resolveEvent']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'adminRecordOrderVerification': {
    methods: ["POST"]
    pattern: '/api/v1/admin/orders/:orderNumber/verification'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/admin/logistics').recordOrderVerificationValidator)>>
      paramsTuple: [ParamValue]
      params: { orderNumber: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/admin/logistics').recordOrderVerificationValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/admin/courier_bookings_controller').default['verify']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/admin/courier_bookings_controller').default['verify']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'listPlatformSettings': {
    methods: ["GET","HEAD"]
    pattern: '/api/v1/admin/settings'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/admin/settings_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/admin/settings_controller').default['index']>>>
    }
  }
  'updatePlatformSetting': {
    methods: ["PUT"]
    pattern: '/api/v1/admin/settings/:key'
    types: {
      body: ExtractBody<InferInput<(typeof import('#validators/admin/settings').updateSettingValidator)>>
      paramsTuple: [ParamValue]
      params: { key: ParamValue }
      query: ExtractQuery<InferInput<(typeof import('#validators/admin/settings').updateSettingValidator)>>
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/admin/settings_controller').default['update']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/admin/settings_controller').default['update']>>> | { status: 422; response: { errors: SimpleError[] } }
    }
  }
  'receiveCourierCallback': {
    methods: ["POST"]
    pattern: '/api/v1/webhooks/couriers/:providerCode/:accountId'
    types: {
      body: {}
      paramsTuple: [ParamValue, ParamValue]
      params: { providerCode: ParamValue; accountId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/webhooks/courier_callbacks_controller').default['receive']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/webhooks/courier_callbacks_controller').default['receive']>>>
    }
  }
  'live.events': {
    methods: ["GET","HEAD"]
    pattern: '/__transmit/events'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: unknown
      errorResponse: unknown
    }
  }
  'live.subscribe': {
    methods: ["POST"]
    pattern: '/__transmit/subscribe'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: unknown
      errorResponse: unknown
    }
  }
  'live.unsubscribe': {
    methods: ["POST"]
    pattern: '/__transmit/unsubscribe'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: unknown
      errorResponse: unknown
    }
  }
  'home': {
    methods: ["GET","HEAD"]
    pattern: '/'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/home_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/home_controller').default['show']>>>
    }
  }
  'legal.document': {
    methods: ["GET","HEAD"]
    pattern: '/legal/:documentSlug'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { documentSlug: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/platform/legal_documents_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/platform/legal_documents_controller').default['show']>>>
    }
  }
  'listing.men': {
    methods: ["GET","HEAD"]
    pattern: '/men'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
    }
  }
  'listing.men.clothing': {
    methods: ["GET","HEAD"]
    pattern: '/men/clothing'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
    }
  }
  'listing.men.t-shirts': {
    methods: ["GET","HEAD"]
    pattern: '/men/t-shirts'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
    }
  }
  'listing.men.shirts': {
    methods: ["GET","HEAD"]
    pattern: '/men/shirts'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
    }
  }
  'listing.men.hoodies': {
    methods: ["GET","HEAD"]
    pattern: '/men/hoodies'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
    }
  }
  'listing.men.jeans': {
    methods: ["GET","HEAD"]
    pattern: '/men/jeans'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
    }
  }
  'listing.men.joggers': {
    methods: ["GET","HEAD"]
    pattern: '/men/joggers'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
    }
  }
  'listing.men.traditional-wear': {
    methods: ["GET","HEAD"]
    pattern: '/men/traditional-wear'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
    }
  }
  'listing.men.footwear': {
    methods: ["GET","HEAD"]
    pattern: '/men/footwear'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
    }
  }
  'listing.men.sneakers': {
    methods: ["GET","HEAD"]
    pattern: '/men/sneakers'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
    }
  }
  'listing.men.bags': {
    methods: ["GET","HEAD"]
    pattern: '/men/bags'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
    }
  }
  'listing.men.watches': {
    methods: ["GET","HEAD"]
    pattern: '/men/watches'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
    }
  }
  'listing.men.accessories': {
    methods: ["GET","HEAD"]
    pattern: '/men/accessories'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
    }
  }
  'listing.women': {
    methods: ["GET","HEAD"]
    pattern: '/women'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
    }
  }
  'listing.women.clothing': {
    methods: ["GET","HEAD"]
    pattern: '/women/clothing'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
    }
  }
  'listing.women.tops': {
    methods: ["GET","HEAD"]
    pattern: '/women/tops'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
    }
  }
  'listing.women.dresses': {
    methods: ["GET","HEAD"]
    pattern: '/women/dresses'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
    }
  }
  'listing.women.jeans': {
    methods: ["GET","HEAD"]
    pattern: '/women/jeans'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
    }
  }
  'listing.women.traditional-wear': {
    methods: ["GET","HEAD"]
    pattern: '/women/traditional-wear'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
    }
  }
  'listing.women.sarees': {
    methods: ["GET","HEAD"]
    pattern: '/women/sarees'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
    }
  }
  'listing.women.kurtas': {
    methods: ["GET","HEAD"]
    pattern: '/women/kurtas'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
    }
  }
  'listing.women.footwear': {
    methods: ["GET","HEAD"]
    pattern: '/women/footwear'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
    }
  }
  'listing.women.sneakers': {
    methods: ["GET","HEAD"]
    pattern: '/women/sneakers'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
    }
  }
  'listing.women.bags': {
    methods: ["GET","HEAD"]
    pattern: '/women/bags'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
    }
  }
  'listing.women.watches': {
    methods: ["GET","HEAD"]
    pattern: '/women/watches'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
    }
  }
  'listing.women.accessories': {
    methods: ["GET","HEAD"]
    pattern: '/women/accessories'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['navigation']>>>
    }
  }
  'listing.category': {
    methods: ["GET","HEAD"]
    pattern: '/c/:categorySlug'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { categorySlug: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['category']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['category']>>>
    }
  }
  'listing.search': {
    methods: ["GET","HEAD"]
    pattern: '/search'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['search']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['search']>>>
    }
  }
  'store.show': {
    methods: ["GET","HEAD"]
    pattern: '/shops/:shopSlug'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { shopSlug: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['store']>>>
    }
  }
  'store.products': {
    methods: ["GET","HEAD"]
    pattern: '/shops/:shopSlug/products'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { shopSlug: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['storeProducts']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/listing_controller').default['storeProducts']>>>
    }
  }
  'store.product': {
    methods: ["GET","HEAD"]
    pattern: '/shops/:shopSlug/p/:segment'
    types: {
      body: {}
      paramsTuple: [ParamValue, ParamValue]
      params: { shopSlug: ParamValue; segment: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/product_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/product_controller').default['show']>>>
    }
  }
  'store.cart': {
    methods: ["GET","HEAD"]
    pattern: '/shops/:shopSlug/cart'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { shopSlug: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/cart/cart_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/cart/cart_controller').default['show']>>>
    }
  }
  'store.checkout': {
    methods: ["GET","HEAD"]
    pattern: '/shops/:shopSlug/checkout'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { shopSlug: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/checkout/checkout_page_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/checkout/checkout_page_controller').default['show']>>>
    }
  }
  'store.track': {
    methods: ["GET","HEAD"]
    pattern: '/shops/:shopSlug/track'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { shopSlug: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/orders/track_controller').default['form']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/orders/track_controller').default['form']>>>
    }
  }
  'store.checkout_complete': {
    methods: ["GET","HEAD"]
    pattern: '/shops/:shopSlug/checkout/complete/:orderNumber'
    types: {
      body: {}
      paramsTuple: [ParamValue, ParamValue]
      params: { shopSlug: ParamValue; orderNumber: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/checkout/checkout_complete_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/checkout/checkout_complete_controller').default['show']>>>
    }
  }
  'store.track_order': {
    methods: ["GET","HEAD"]
    pattern: '/shops/:shopSlug/track/:orderNumber'
    types: {
      body: {}
      paramsTuple: [ParamValue, ParamValue]
      params: { shopSlug: ParamValue; orderNumber: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/orders/track_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/orders/track_controller').default['show']>>>
    }
  }
  'product.show': {
    methods: ["GET","HEAD"]
    pattern: '/p/:segment'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { segment: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/product_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/catalog/product_controller').default['show']>>>
    }
  }
  'cart.show': {
    methods: ["GET","HEAD"]
    pattern: '/cart'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/cart/cart_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/cart/cart_controller').default['show']>>>
    }
  }
  'checkout.show': {
    methods: ["GET","HEAD"]
    pattern: '/checkout'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/checkout/checkout_page_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/checkout/checkout_page_controller').default['show']>>>
    }
  }
  'checkout.complete': {
    methods: ["GET","HEAD"]
    pattern: '/checkout/complete/:orderNumber'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { orderNumber: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/checkout/checkout_complete_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/checkout/checkout_complete_controller').default['show']>>>
    }
  }
  'track.form': {
    methods: ["GET","HEAD"]
    pattern: '/track'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/orders/track_controller').default['form']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/orders/track_controller').default['form']>>>
    }
  }
  'track.order': {
    methods: ["GET","HEAD"]
    pattern: '/track/:orderNumber'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { orderNumber: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/orders/track_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/orders/track_controller').default['show']>>>
    }
  }
  'track.open': {
    methods: ["GET","HEAD"]
    pattern: '/track/open/:token'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { token: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/orders/track_controller').default['open']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/orders/track_controller').default['open']>>>
    }
  }
  'messages.open': {
    methods: ["GET","HEAD"]
    pattern: '/messages/open/:token'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { token: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/messaging/chat_links_controller').default['open']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/messaging/chat_links_controller').default['open']>>>
    }
  }
  'messages.emails': {
    methods: ["GET","HEAD"]
    pattern: '/messages/emails/:token'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { token: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/messaging/chat_links_controller').default['emails']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/messaging/chat_links_controller').default['emails']>>>
    }
  }
  'seo.robots': {
    methods: ["GET","HEAD"]
    pattern: '/robots.txt'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/platform/seo_controller').default['robots']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/platform/seo_controller').default['robots']>>>
    }
  }
  'seo.sitemap': {
    methods: ["GET","HEAD"]
    pattern: '/sitemap.xml'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/platform/seo_controller').default['sitemapIndex']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/platform/seo_controller').default['sitemapIndex']>>>
    }
  }
  'seo.sitemap_file': {
    methods: ["GET","HEAD"]
    pattern: '/sitemaps/:file'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { file: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/platform/seo_controller').default['sitemapFile']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/platform/seo_controller').default['sitemapFile']>>>
    }
  }
  'login': {
    methods: ["GET","HEAD"]
    pattern: '/login'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/auth/identity/session_controller').default['logIn']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/auth/identity/session_controller').default['logIn']>>>
    }
  }
  'signup': {
    methods: ["GET","HEAD"]
    pattern: '/signup'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/auth/identity/registration_controller').default['signUp']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/auth/identity/registration_controller').default['signUp']>>>
    }
  }
  'verify_email': {
    methods: ["GET","HEAD"]
    pattern: '/verify-email'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/auth/identity/registration_controller').default['verifyEmail']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/auth/identity/registration_controller').default['verifyEmail']>>>
    }
  }
  'forgot_password': {
    methods: ["GET","HEAD"]
    pattern: '/forgot-password'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/auth/identity/password_reset_controller').default['forgotPassword']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/auth/identity/password_reset_controller').default['forgotPassword']>>>
    }
  }
  'reset_password': {
    methods: ["GET","HEAD"]
    pattern: '/reset-password'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/auth/identity/password_reset_controller').default['resetPassword']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/auth/identity/password_reset_controller').default['resetPassword']>>>
    }
  }
  'mfa': {
    methods: ["GET","HEAD"]
    pattern: '/mfa'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/auth/identity/mfa_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/auth/identity/mfa_controller').default['show']>>>
    }
  }
  'account.overview': {
    methods: ["GET","HEAD"]
    pattern: '/account'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/account/identity/account_controller').default['overview']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/account/identity/account_controller').default['overview']>>>
    }
  }
  'account.orders': {
    methods: ["GET","HEAD"]
    pattern: '/account/orders'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/account/orders/orders_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/account/orders/orders_controller').default['index']>>>
    }
  }
  'account.order': {
    methods: ["GET","HEAD"]
    pattern: '/account/orders/:orderNumber'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { orderNumber: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/account/orders/orders_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/account/orders/orders_controller').default['show']>>>
    }
  }
  'account.addresses': {
    methods: ["GET","HEAD"]
    pattern: '/account/addresses'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/account/identity/account_controller').default['addresses']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/account/identity/account_controller').default['addresses']>>>
    }
  }
  'account.security': {
    methods: ["GET","HEAD"]
    pattern: '/account/security'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/account/identity/account_controller').default['security']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/account/identity/account_controller').default['security']>>>
    }
  }
  'messages': {
    methods: ["GET","HEAD"]
    pattern: '/messages'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/storefront/messaging/messages_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/storefront/messaging/messages_controller').default['index']>>>
    }
  }
  'seller.overview': {
    methods: ["GET","HEAD"]
    pattern: '/seller/:shopSlug'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { shopSlug: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/seller/shops/shop_controller').default['overview']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/seller/shops/shop_controller').default['overview']>>>
    }
  }
  'seller.settings': {
    methods: ["GET","HEAD"]
    pattern: '/seller/:shopSlug/settings'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { shopSlug: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/seller/shops/shop_controller').default['settings']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/seller/shops/shop_controller').default['settings']>>>
    }
  }
  'seller.shipping': {
    methods: ["GET","HEAD"]
    pattern: '/seller/:shopSlug/shipping'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { shopSlug: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/seller/shops/shop_controller').default['shipping']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/seller/shops/shop_controller').default['shipping']>>>
    }
  }
  'seller.preview': {
    methods: ["GET","HEAD"]
    pattern: '/seller/:shopSlug/preview'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { shopSlug: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/seller/shops/store_preview_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/seller/shops/store_preview_controller').default['show']>>>
    }
  }
  'seller.preview.products': {
    methods: ["GET","HEAD"]
    pattern: '/seller/:shopSlug/preview/products'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { shopSlug: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/seller/shops/store_preview_controller').default['products']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/seller/shops/store_preview_controller').default['products']>>>
    }
  }
  'seller.products': {
    methods: ["GET","HEAD"]
    pattern: '/seller/:shopSlug/products'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { shopSlug: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/seller/catalog/products_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/seller/catalog/products_controller').default['index']>>>
    }
  }
  'seller.products.new': {
    methods: ["GET","HEAD"]
    pattern: '/seller/:shopSlug/products/new'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { shopSlug: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/seller/catalog/products_controller').default['create']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/seller/catalog/products_controller').default['create']>>>
    }
  }
  'seller.products.edit': {
    methods: ["GET","HEAD"]
    pattern: '/seller/:shopSlug/products/:productId'
    types: {
      body: {}
      paramsTuple: [ParamValue, ParamValue]
      params: { shopSlug: ParamValue; productId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/seller/catalog/products_controller').default['edit']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/seller/catalog/products_controller').default['edit']>>>
    }
  }
  'seller.inventory': {
    methods: ["GET","HEAD"]
    pattern: '/seller/:shopSlug/inventory'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { shopSlug: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/seller/inventory/inventory_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/seller/inventory/inventory_controller').default['index']>>>
    }
  }
  'seller.inventory.history': {
    methods: ["GET","HEAD"]
    pattern: '/seller/:shopSlug/inventory/:variantId'
    types: {
      body: {}
      paramsTuple: [ParamValue, ParamValue]
      params: { shopSlug: ParamValue; variantId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/seller/inventory/inventory_controller').default['history']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/seller/inventory/inventory_controller').default['history']>>>
    }
  }
  'seller.orders': {
    methods: ["GET","HEAD"]
    pattern: '/seller/:shopSlug/orders'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { shopSlug: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/seller/orders/orders_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/seller/orders/orders_controller').default['index']>>>
    }
  }
  'seller.order': {
    methods: ["GET","HEAD"]
    pattern: '/seller/:shopSlug/orders/:shopOrderNumber'
    types: {
      body: {}
      paramsTuple: [ParamValue, ParamValue]
      params: { shopSlug: ParamValue; shopOrderNumber: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/seller/orders/orders_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/seller/orders/orders_controller').default['show']>>>
    }
  }
  'seller.delivery': {
    methods: ["GET","HEAD"]
    pattern: '/seller/:shopSlug/delivery'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { shopSlug: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/seller/orders/delivery_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/seller/orders/delivery_controller').default['index']>>>
    }
  }
  'seller.reports': {
    methods: ["GET","HEAD"]
    pattern: '/seller/:shopSlug/reports'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { shopSlug: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/seller/orders/reports_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/seller/orders/reports_controller').default['index']>>>
    }
  }
  'seller.finance': {
    methods: ["GET","HEAD"]
    pattern: '/seller/:shopSlug/finance'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { shopSlug: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/seller/orders/finance_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/seller/orders/finance_controller').default['index']>>>
    }
  }
  'seller.messages': {
    methods: ["GET","HEAD"]
    pattern: '/seller/:shopSlug/messages'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { shopSlug: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/seller/messaging/messages_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/seller/messaging/messages_controller').default['index']>>>
    }
  }
  'seller.messages.conversation': {
    methods: ["GET","HEAD"]
    pattern: '/seller/:shopSlug/messages/:conversationId'
    types: {
      body: {}
      paramsTuple: [ParamValue, ParamValue]
      params: { shopSlug: ParamValue; conversationId: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/seller/messaging/messages_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/seller/messaging/messages_controller').default['index']>>>
    }
  }
  'admin.logistics': {
    methods: ["GET","HEAD"]
    pattern: '/admin/logistics'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/admin/logistics/accounts_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/admin/logistics/accounts_controller').default['index']>>>
    }
  }
  'admin.settings': {
    methods: ["GET","HEAD"]
    pattern: '/admin/settings'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/admin/platform/settings_controller').default['index']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/admin/platform/settings_controller').default['index']>>>
    }
  }
  'dev.design_system': {
    methods: ["GET","HEAD"]
    pattern: '/dev/design-system'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: unknown
      errorResponse: unknown
    }
  }
  'dev.overlays': {
    methods: ["GET","HEAD"]
    pattern: '/dev/overlays'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: unknown
      errorResponse: unknown
    }
  }
  'dev.sign_in': {
    methods: ["GET","HEAD"]
    pattern: '/dev/sign-in'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/dev/sign_in_controller').default['show']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/dev/sign_in_controller').default['show']>>>
    }
  }
  'dev.sign_in.store': {
    methods: ["POST"]
    pattern: '/dev/sign-in/:id'
    types: {
      body: {}
      paramsTuple: [ParamValue]
      params: { id: ParamValue }
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/dev/sign_in_controller').default['store']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/dev/sign_in_controller').default['store']>>>
    }
  }
  'dev.sign_out': {
    methods: ["POST"]
    pattern: '/dev/sign-out'
    types: {
      body: {}
      paramsTuple: []
      params: {}
      query: {}
      response: ExtractResponse<Awaited<ReturnType<import('#controllers/dev/sign_in_controller').default['destroy']>>>
      errorResponse: ExtractErrorResponse<Awaited<ReturnType<import('#controllers/dev/sign_in_controller').default['destroy']>>>
    }
  }
}
