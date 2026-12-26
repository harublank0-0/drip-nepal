import '@adonisjs/inertia/types'

import type React from 'react'
import type { Prettify } from '@adonisjs/core/types/common'

type ExtractProps<T> =
  T extends React.FC<infer Props>
    ? Prettify<Omit<Props, 'children'>>
    : T extends React.Component<infer Props>
      ? Prettify<Omit<Props, 'children'>>
      : never

declare module '@adonisjs/inertia/types' {
  export interface InertiaPages {
    'account/addresses': ExtractProps<(typeof import('../../inertia/pages/account/addresses.tsx'))['default']>
    'account/messages': ExtractProps<(typeof import('../../inertia/pages/account/messages.tsx'))['default']>
    'account/order': ExtractProps<(typeof import('../../inertia/pages/account/order.tsx'))['default']>
    'account/orders': ExtractProps<(typeof import('../../inertia/pages/account/orders.tsx'))['default']>
    'account/overview': ExtractProps<(typeof import('../../inertia/pages/account/overview.tsx'))['default']>
    'account/security': ExtractProps<(typeof import('../../inertia/pages/account/security.tsx'))['default']>
    'admin/forbidden': ExtractProps<(typeof import('../../inertia/pages/admin/forbidden.tsx'))['default']>
    'admin/logistics': ExtractProps<(typeof import('../../inertia/pages/admin/logistics.tsx'))['default']>
    'admin/settings': ExtractProps<(typeof import('../../inertia/pages/admin/settings.tsx'))['default']>
    'auth/forgot_password': ExtractProps<(typeof import('../../inertia/pages/auth/forgot_password.tsx'))['default']>
    'auth/login': ExtractProps<(typeof import('../../inertia/pages/auth/login.tsx'))['default']>
    'auth/mfa': ExtractProps<(typeof import('../../inertia/pages/auth/mfa.tsx'))['default']>
    'auth/reset_password': ExtractProps<(typeof import('../../inertia/pages/auth/reset_password.tsx'))['default']>
    'auth/signup': ExtractProps<(typeof import('../../inertia/pages/auth/signup.tsx'))['default']>
    'auth/verify_email': ExtractProps<(typeof import('../../inertia/pages/auth/verify_email.tsx'))['default']>
    'dev/design_system/color_card': ExtractProps<(typeof import('../../inertia/pages/dev/design_system/color_card.tsx'))['default']>
    'dev/design_system/colors': ExtractProps<(typeof import('../../inertia/pages/dev/design_system/colors.ts'))['default']>
    'dev/design_system/design_buttons': ExtractProps<(typeof import('../../inertia/pages/dev/design_system/design_buttons.tsx'))['default']>
    'dev/design_system/design_card': ExtractProps<(typeof import('../../inertia/pages/dev/design_system/design_card.tsx'))['default']>
    'dev/design_system/index': ExtractProps<(typeof import('../../inertia/pages/dev/design_system/index.tsx'))['default']>
    'dev/design_system/theme_section': ExtractProps<(typeof import('../../inertia/pages/dev/design_system/theme_section.tsx'))['default']>
    'dev/overlays': ExtractProps<(typeof import('../../inertia/pages/dev/overlays.tsx'))['default']>
    'dev/sign_in': ExtractProps<(typeof import('../../inertia/pages/dev/sign_in.tsx'))['default']>
    'errors/busy': ExtractProps<(typeof import('../../inertia/pages/errors/busy.tsx'))['default']>
    'errors/forbidden': ExtractProps<(typeof import('../../inertia/pages/errors/forbidden.tsx'))['default']>
    'errors/not_found': ExtractProps<(typeof import('../../inertia/pages/errors/not_found.tsx'))['default']>
    'errors/server_error': ExtractProps<(typeof import('../../inertia/pages/errors/server_error.tsx'))['default']>
    'seller/delivery': ExtractProps<(typeof import('../../inertia/pages/seller/delivery.tsx'))['default']>
    'seller/finance': ExtractProps<(typeof import('../../inertia/pages/seller/finance.tsx'))['default']>
    'seller/inventory': ExtractProps<(typeof import('../../inertia/pages/seller/inventory.tsx'))['default']>
    'seller/messages': ExtractProps<(typeof import('../../inertia/pages/seller/messages.tsx'))['default']>
    'seller/order': ExtractProps<(typeof import('../../inertia/pages/seller/order.tsx'))['default']>
    'seller/orders': ExtractProps<(typeof import('../../inertia/pages/seller/orders.tsx'))['default']>
    'seller/overview': ExtractProps<(typeof import('../../inertia/pages/seller/overview.tsx'))['default']>
    'seller/product_edit': ExtractProps<(typeof import('../../inertia/pages/seller/product_edit.tsx'))['default']>
    'seller/product_new': ExtractProps<(typeof import('../../inertia/pages/seller/product_new.tsx'))['default']>
    'seller/products': ExtractProps<(typeof import('../../inertia/pages/seller/products.tsx'))['default']>
    'seller/reports': ExtractProps<(typeof import('../../inertia/pages/seller/reports.tsx'))['default']>
    'seller/settings': ExtractProps<(typeof import('../../inertia/pages/seller/settings.tsx'))['default']>
    'seller/shipping': ExtractProps<(typeof import('../../inertia/pages/seller/shipping.tsx'))['default']>
    'seller/stock_history': ExtractProps<(typeof import('../../inertia/pages/seller/stock_history.tsx'))['default']>
    'seller/store_preview_products': ExtractProps<(typeof import('../../inertia/pages/seller/store_preview_products.tsx'))['default']>
    'seller/store_preview': ExtractProps<(typeof import('../../inertia/pages/seller/store_preview.tsx'))['default']>
    'storefront/cart': ExtractProps<(typeof import('../../inertia/pages/storefront/cart.tsx'))['default']>
    'storefront/chat_emails': ExtractProps<(typeof import('../../inertia/pages/storefront/chat_emails.tsx'))['default']>
    'storefront/chat_link': ExtractProps<(typeof import('../../inertia/pages/storefront/chat_link.tsx'))['default']>
    'storefront/checkout_complete': ExtractProps<(typeof import('../../inertia/pages/storefront/checkout_complete.tsx'))['default']>
    'storefront/checkout': ExtractProps<(typeof import('../../inertia/pages/storefront/checkout.tsx'))['default']>
    'storefront/home': ExtractProps<(typeof import('../../inertia/pages/storefront/home.tsx'))['default']>
    'storefront/legal_document': ExtractProps<(typeof import('../../inertia/pages/storefront/legal_document.tsx'))['default']>
    'storefront/listing': ExtractProps<(typeof import('../../inertia/pages/storefront/listing.tsx'))['default']>
    'storefront/messages': ExtractProps<(typeof import('../../inertia/pages/storefront/messages.tsx'))['default']>
    'storefront/product': ExtractProps<(typeof import('../../inertia/pages/storefront/product.tsx'))['default']>
    'storefront/shop_products': ExtractProps<(typeof import('../../inertia/pages/storefront/shop_products.tsx'))['default']>
    'storefront/shop': ExtractProps<(typeof import('../../inertia/pages/storefront/shop.tsx'))['default']>
    'storefront/track_order': ExtractProps<(typeof import('../../inertia/pages/storefront/track_order.tsx'))['default']>
    'storefront/track': ExtractProps<(typeof import('../../inertia/pages/storefront/track.tsx'))['default']>
  }
}
