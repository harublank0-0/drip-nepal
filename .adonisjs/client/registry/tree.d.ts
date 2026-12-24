/* eslint-disable prettier/prettier */
import type { routes } from './index.ts'

export interface ApiDefinition {
  drive: {
    fs: {
      serve: typeof routes['drive.fs.serve']
    }
  }
  signUp: typeof routes['signUp']
  logIn: typeof routes['logIn']
  logOut: typeof routes['logOut']
  verifyMfaChallenge: typeof routes['verifyMfaChallenge']
  resendEmailVerification: typeof routes['resendEmailVerification']
  confirmEmail: typeof routes['confirmEmail']
  requestPasswordReset: typeof routes['requestPasswordReset']
  resetPassword: typeof routes['reset_password']
  getMe: typeof routes['getMe']
  updateMe: typeof routes['updateMe']
  requestAccountDeletion: typeof routes['requestAccountDeletion']
  changePassword: typeof routes['changePassword']
  revokeAllSessions: typeof routes['revokeAllSessions']
  startTotpEnrollment: typeof routes['startTotpEnrollment']
  confirmTotpEnrollment: typeof routes['confirmTotpEnrollment']
  listProvinces: typeof routes['listProvinces']
  listDistricts: typeof routes['listDistricts']
  listLocalLevels: typeof routes['listLocalLevels']
  lookUpAddress: typeof routes['lookUpAddress']
  searchPlaces: typeof routes['searchPlaces']
  listCategories: typeof routes['listCategories']
  listAttributes: typeof routes['listAttributes']
  listProducts: typeof routes['listProducts']
  getProduct: typeof routes['getProduct']
  getPublicShop: typeof routes['getPublicShop']
  listAddresses: typeof routes['listAddresses']
  createAddress: typeof routes['createAddress']
  updateAddress: typeof routes['updateAddress']
  deleteAddress: typeof routes['deleteAddress']
  listMyOrders: typeof routes['listMyOrders']
  getMyOrder: typeof routes['getMyOrder']
  cancelMyShopOrder: typeof routes['cancelMyShopOrder']
  getCart: typeof routes['getCart']
  addCartItem: typeof routes['addCartItem']
  updateCartItem: typeof routes['updateCartItem']
  removeCartItem: typeof routes['removeCartItem']
  quoteCheckout: typeof routes['quoteCheckout']
  placeOrder: typeof routes['placeOrder']
  lookupOrder: typeof routes['lookupOrder']
  cancelTrackedShopOrder: typeof routes['cancelTrackedShopOrder']
  startConversation: typeof routes['startConversation']
  requestChatCode: typeof routes['requestChatCode']
  verifyChatCode: typeof routes['verifyChatCode']
  openChatLink: typeof routes['openChatLink']
  setChatEmails: typeof routes['setChatEmails']
  closeGuestChats: typeof routes['closeGuestChats']
  sendMessage: typeof routes['sendMessage']
  listMyConversations: typeof routes['listMyConversations']
  listConversationMessages: typeof routes['listConversationMessages']
  markConversationRead: typeof routes['markConversationRead']
  blockConversation: typeof routes['blockConversation']
  unblockConversation: typeof routes['unblockConversation']
  setConversationEmails: typeof routes['setConversationEmails']
  createChatPhoto: typeof routes['createChatPhoto']
  getChatPhoto: typeof routes['getChatPhoto']
  completeChatPhoto: typeof routes['completeChatPhoto']
  viewChatPhoto: typeof routes['viewChatPhoto']
  listMyShops: typeof routes['listMyShops']
  getSellerShop: typeof routes['getSellerShop']
  updateShopProfile: typeof routes['updateShopProfile']
  updateStorefront: typeof routes['updateStorefront']
  getShopShipping: typeof routes['getShopShipping']
  replaceShopShipping: typeof routes['replaceShopShipping']
  listShopProducts: typeof routes['listShopProducts']
  createProduct: typeof routes['createProduct']
  getShopProduct: typeof routes['getShopProduct']
  updateProduct: typeof routes['updateProduct']
  replaceProductVariants: typeof routes['replaceProductVariants']
  replaceProductMedia: typeof routes['replaceProductMedia']
  publishProduct: typeof routes['publishProduct']
  unpublishProduct: typeof routes['unpublishProduct']
  archiveProduct: typeof routes['archiveProduct']
  restoreProduct: typeof routes['restoreProduct']
  listInventory: typeof routes['listInventory']
  adjustInventory: typeof routes['adjustInventory']
  stocktakeInventory: typeof routes['stocktakeInventory']
  createMediaUpload: typeof routes['createMediaUpload']
  completeMediaUpload: typeof routes['completeMediaUpload']
  getMediaUpload: typeof routes['getMediaUpload']
  listShopOrders: typeof routes['listShopOrders']
  getShopOrder: typeof routes['getShopOrder']
  acceptShopOrder: typeof routes['acceptShopOrder']
  rejectShopOrder: typeof routes['rejectShopOrder']
  recordPhoneConfirmation: typeof routes['recordPhoneConfirmation']
  recordFulfillmentEvent: typeof routes['recordFulfillmentEvent']
  recordCodCollection: typeof routes['recordCodCollection']
  listShopConversations: typeof routes['listShopConversations']
  listShopConversationMessages: typeof routes['listShopConversationMessages']
  sendShopMessage: typeof routes['sendShopMessage']
  markShopConversationRead: typeof routes['markShopConversationRead']
  blockShopConversation: typeof routes['blockShopConversation']
  unblockShopConversation: typeof routes['unblockShopConversation']
  markShopConversationUnread: typeof routes['markShopConversationUnread']
  setShopChatEmails: typeof routes['setShopChatEmails']
  createShopChatPhoto: typeof routes['createShopChatPhoto']
  getShopChatPhoto: typeof routes['getShopChatPhoto']
  completeShopChatPhoto: typeof routes['completeShopChatPhoto']
  viewShopChatPhoto: typeof routes['viewShopChatPhoto']
  getLogisticsSettings: typeof routes['getLogisticsSettings']
  replaceLogisticsSettings: typeof routes['replaceLogisticsSettings']
  createShopCourierAccount: typeof routes['createShopCourierAccount']
  rekeyShopCourierAccount: typeof routes['rekeyShopCourierAccount']
  disableShopCourierAccount: typeof routes['disableShopCourierAccount']
  createPickupAddress: typeof routes['createPickupAddress']
  updatePickupAddress: typeof routes['updatePickupAddress']
  archivePickupAddress: typeof routes['archivePickupAddress']
  getCourierBookingOptions: typeof routes['getCourierBookingOptions']
  bookCourierShipment: typeof routes['bookCourierShipment']
  cancelCourierBooking: typeof routes['cancelCourierBooking']
  recordCourierCancellation: typeof routes['recordCourierCancellation']
  adminListLogisticsAccounts: typeof routes['adminListLogisticsAccounts']
  adminCreateLogisticsAccount: typeof routes['adminCreateLogisticsAccount']
  adminRekeyLogisticsAccount: typeof routes['adminRekeyLogisticsAccount']
  adminAllowShopOnLogisticsAccount: typeof routes['adminAllowShopOnLogisticsAccount']
  adminRemoveShopFromLogisticsAccount: typeof routes['adminRemoveShopFromLogisticsAccount']
  adminSetLogisticsAccountStatus: typeof routes['adminSetLogisticsAccountStatus']
  adminSetShopLogisticsEnabled: typeof routes['adminSetShopLogisticsEnabled']
  adminListLogisticsBranches: typeof routes['adminListLogisticsBranches']
  adminSyncLogisticsBranches: typeof routes['adminSyncLogisticsBranches']
  adminUpdateLogisticsBranch: typeof routes['adminUpdateLogisticsBranch']
  adminListCourierBookings: typeof routes['adminListCourierBookings']
  adminResolveCourierBooking: typeof routes['adminResolveCourierBooking']
  adminRefreshCourierStatus: typeof routes['adminRefreshCourierStatus']
  adminListCourierEvents: typeof routes['adminListCourierEvents']
  adminResolveCourierEvent: typeof routes['adminResolveCourierEvent']
  adminRecordOrderVerification: typeof routes['adminRecordOrderVerification']
  listPlatformSettings: typeof routes['listPlatformSettings']
  updatePlatformSetting: typeof routes['updatePlatformSetting']
  receiveCourierCallback: typeof routes['receiveCourierCallback']
  live: {
    events: typeof routes['live.events']
    subscribe: typeof routes['live.subscribe']
    unsubscribe: typeof routes['live.unsubscribe']
  }
  home: typeof routes['home']
  legal: {
    document: typeof routes['legal.document']
  }
  listing: {
    men: typeof routes['listing.men'] & {
      clothing: typeof routes['listing.men.clothing']
      tShirts: typeof routes['listing.men.t-shirts']
      shirts: typeof routes['listing.men.shirts']
      hoodies: typeof routes['listing.men.hoodies']
      jeans: typeof routes['listing.men.jeans']
      joggers: typeof routes['listing.men.joggers']
      traditionalWear: typeof routes['listing.men.traditional-wear']
      footwear: typeof routes['listing.men.footwear']
      sneakers: typeof routes['listing.men.sneakers']
      bags: typeof routes['listing.men.bags']
      watches: typeof routes['listing.men.watches']
      accessories: typeof routes['listing.men.accessories']
    }
    women: typeof routes['listing.women'] & {
      clothing: typeof routes['listing.women.clothing']
      tops: typeof routes['listing.women.tops']
      dresses: typeof routes['listing.women.dresses']
      jeans: typeof routes['listing.women.jeans']
      traditionalWear: typeof routes['listing.women.traditional-wear']
      sarees: typeof routes['listing.women.sarees']
      kurtas: typeof routes['listing.women.kurtas']
      footwear: typeof routes['listing.women.footwear']
      sneakers: typeof routes['listing.women.sneakers']
      bags: typeof routes['listing.women.bags']
      watches: typeof routes['listing.women.watches']
      accessories: typeof routes['listing.women.accessories']
    }
    category: typeof routes['listing.category']
    search: typeof routes['listing.search']
  }
  store: {
    show: typeof routes['store.show']
  }
  product: {
    show: typeof routes['product.show']
  }
  cart: {
    show: typeof routes['cart.show']
  }
  checkout: {
    show: typeof routes['checkout.show']
    complete: typeof routes['checkout.complete']
  }
  track: {
    form: typeof routes['track.form']
    order: typeof routes['track.order']
    open: typeof routes['track.open']
  }
  messages: typeof routes['messages'] & {
    open: typeof routes['messages.open']
    emails: typeof routes['messages.emails']
  }
  seo: {
    robots: typeof routes['seo.robots']
    sitemap: typeof routes['seo.sitemap']
    sitemapFile: typeof routes['seo.sitemap_file']
  }
  login: typeof routes['login']
  signup: typeof routes['signup']
  verifyEmail: typeof routes['verify_email']
  forgotPassword: typeof routes['forgot_password']
  mfa: typeof routes['mfa']
  account: {
    overview: typeof routes['account.overview']
    orders: typeof routes['account.orders']
    order: typeof routes['account.order']
    addresses: typeof routes['account.addresses']
    security: typeof routes['account.security']
  }
  seller: {
    overview: typeof routes['seller.overview']
    settings: typeof routes['seller.settings']
    shipping: typeof routes['seller.shipping']
    products: typeof routes['seller.products'] & {
      new: typeof routes['seller.products.new']
      edit: typeof routes['seller.products.edit']
    }
    inventory: typeof routes['seller.inventory'] & {
      history: typeof routes['seller.inventory.history']
    }
    orders: typeof routes['seller.orders']
    order: typeof routes['seller.order']
    messages: typeof routes['seller.messages'] & {
      conversation: typeof routes['seller.messages.conversation']
    }
  }
  admin: {
    logistics: typeof routes['admin.logistics']
    settings: typeof routes['admin.settings']
  }
  dev: {
    designSystem: typeof routes['dev.design_system']
    overlays: typeof routes['dev.overlays']
    signIn: typeof routes['dev.sign_in'] & {
      store: typeof routes['dev.sign_in.store']
    }
    signOut: typeof routes['dev.sign_out']
  }
}
