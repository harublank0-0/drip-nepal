/*
 * T-ARCH-001 (docs/09 §2.4, docs/03 §4.3): the module dependency rules of
 * docs/09 §2.2, run by dependency-cruiser over app/, start/ and database/
 * (`pnpm lint:arch`). T-SEC-016 is rule 8: outbound HTTP only inside a
 * module's providers/ folder. The fetch and WebSocket globals, which no
 * import rule can see, are banned by eslint.config.js.
 */

// The canonical chain of docs/03 §4.1, lowest first.
const ORDER = [
  'platform',
  'audit',
  'logistics',
  'identity',
  'shops',
  'media',
  'catalog',
  'inventory',
  'pricing',
  'cart',
  'checkout',
]
// Beyond the chain: checkout may use orders and what they may use; orders
// may use payments and ledger; payments may use ledger; messaging (chat,
// proposed) may use orders but not cart, checkout, payments or ledger
// (docs/09 §2.2).
const EXTRA = {
  orders: ['payments', 'ledger'],
  payments: ['ledger'],
  checkout: ['orders', 'payments', 'ledger'],
  messaging: ['orders'],
}
// May use everything up to pricing (docs/03 §4.1).
const RIGHT = ['orders', 'payments', 'ledger', 'messaging']
// Another module's private folders (docs/09 §2.1).
const PRIVATE = '(domain|jobs|providers|internal)'
const MODULES = [...ORDER, ...RIGHT, 'notifications']

function allowedFor(module) {
  if (module === 'notifications') return [...ORDER, ...RIGHT] // queries.ts only, rule 4
  const rank = RIGHT.includes(module) ? ORDER.indexOf('pricing') : ORDER.indexOf(module) - 1
  return [...ORDER.slice(0, rank + 1), ...(EXTRA[module] ?? [])]
}

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    // 1. No cycles in app/ outside app/models/: Lucid models declare their
    // relations on both sides (docs/09 §2.4 note "Model cycles").
    {
      name: 'no-cycles',
      comment: 'No import cycles in app/ (docs/09 §2.4 rule 1)',
      severity: 'error',
      from: { path: '^app/', pathNot: '^app/models/' },
      to: { circular: true, viaOnly: { pathNot: '^app/models/' } },
    },
    // 2. Another module's private folders are off limits.
    {
      name: 'public-surface-only',
      comment: "Import another module's actions/, queries.ts or events.ts only (docs/09 §2.1)",
      severity: 'error',
      from: { path: '^app/modules/([^/]+)/' },
      to: { path: `^app/modules/([^/]+)/${PRIVATE}/`, pathNot: '^app/modules/$1/' },
    },
    // 3. Rank rule: no upward imports, one rule per module.
    ...MODULES.map((module) => ({
      name: `rank-${module}`,
      comment: `${module} imports only the modules docs/09 §2.2 allows it`,
      severity: 'error',
      from: { path: `^app/modules/${module}/` },
      to: {
        path: '^app/modules/[^/]+/',
        pathNot: `^app/modules/(${[module, ...allowedFor(module)].join('|')})/`,
      },
    })),
    // 4. notifications may read queries.ts only; nobody imports notifications.
    {
      name: 'notifications-read-only',
      comment: 'notifications reads queries.ts, never actions/ or events.ts (docs/09 §2.3 item 7)',
      severity: 'error',
      from: { path: '^app/modules/notifications/' },
      to: { path: '^app/modules/(?!notifications/|platform/)[^/]+/(actions/|events\\.ts)' },
    },
    {
      name: 'nobody-imports-notifications',
      comment: 'No module imports notifications (docs/09 §2.2)',
      severity: 'error',
      from: { path: '^app/', pathNot: '^app/modules/notifications/' },
      to: { path: '^app/modules/notifications/' },
    },
    // 5. A module and its models import only models of tables it or a
    // lower module owns.
    ...require('./architecture/model_rules.cjs')(
      require('./architecture/model-ownership.json'),
      allowedFor,
      MODULES
    ),
    // 6. Controllers: models as types only, and no db service (they open no
    // transaction).
    {
      name: 'controllers-no-model-values',
      comment: 'Controllers use models as types only (docs/09 §2.4 rule 6)',
      severity: 'error',
      from: { path: '^app/controllers/' },
      to: { path: '^app/models/', dependencyTypesNot: ['type-only'] },
    },
    {
      name: 'controllers-no-db',
      comment: 'Controllers open no transaction and run no query (docs/09 §2.4 rule 6)',
      severity: 'error',
      from: { path: '^app/controllers/' },
      to: { path: '@adonisjs/lucid/(build/)?services/db' },
    },
    // 7. Migrations import nothing from the application (RF-41, docs/04 §20.2.2).
    {
      name: 'migrations-self-contained',
      comment: 'Migrations import nothing from app/, shared/ or start/ (docs/09 §8.2)',
      severity: 'error',
      from: { path: '^database/migrations/' },
      to: { path: '^(app|shared|start)/' },
    },
    // 8. Provider SDKs and outbound HTTP only inside adapters (ADR-0016,
    // docs/07 §7.4 and TM-13): T-SEC-016.
    {
      name: 'sdk-in-adapters-only',
      comment: 'HTTP clients and provider SDKs only in providers/ (T-SEC-016, docs/07 TM-13)',
      severity: 'error',
      from: { path: '^(app|start)/', pathNot: '^app/modules/[^/]+/providers/' },
      to: {
        // @adonisjs/mail too: its service sends without the port's guard (docs/03 §11.5).
        // The SMS client too: it would text without the test-number list (docs/03 §11.5).
        path: 'node_modules/(@aws-sdk|nodemailer|@adonisjs/mail|@harublank0-0/nest-sms-sdk|ky|undici|axios|got|node-fetch)/',
      },
    },
    // 8b. sharp, which parses untrusted bytes, only in the media module's
    // image codec, which allows only three loaders (docs/03 §7.5, 07 TM-15).
    {
      name: 'sharp-in-image-codec-only',
      comment: 'sharp only in app/modules/media/internal/image_codec.ts (docs/03 §7.5, 07 TM-15)',
      severity: 'error',
      from: { pathNot: '^app/modules/media/internal/image_codec\\.ts$' },
      to: { path: 'node_modules/sharp/' },
    },
    {
      name: 'core-network-in-adapters-only',
      comment: 'Node network modules only in providers/ (T-SEC-016, docs/07 TM-13)',
      severity: 'error',
      from: { path: '^(app|start)/', pathNot: '^app/modules/[^/]+/providers/' },
      to: { dependencyTypes: ['core'], path: '^(node:)?(http|https|http2|tls|dgram)$' },
    },
    // `net` as well, except in rate_limits.ts, which imports only the
    // address parsers isIPv4 and isIPv6 and opens no socket (docs/09 §2.4,
    // "Outbound HTTP only through adapters").
    {
      name: 'core-net-in-adapters-only',
      comment: 'node:net only in providers/ (T-SEC-016, docs/07 TM-13)',
      severity: 'error',
      from: {
        path: '^(app|start)/',
        pathNot: ['^app/modules/[^/]+/providers/', '^app/modules/platform/rate_limits\\.ts$'],
      },
      to: { dependencyTypes: ['core'], path: '^(node:)?net$' },
    },
    // 9. Field decryption only for the docs/07 §5.5 allowlist (T-SEC-034): the
    // courier adapter for an account's credentials, the courier booking job for
    // the delivery-address snapshot it sends, the seller logistics
    // transformer for the shop's own pickup addresses, the TOTP verifier
    // for a staff member's secret (M1 part 5), the customer address
    // transformer for the user's own address book (M1 part 6b), and the shop
    // profile transformer for the owner's grievance phone (R1-S part 1a), and
    // the identity helper that hashes a saved address's recipient phone for the
    // checkout's per-phone COD count (R1-S part 4e), and the identity helper that
    // re-encrypts a saved address into an order's snapshot (R1-S part 4f), and the
    // customer order transformer for the caller's own order snapshot (07 §5.5
    // "Customer order and address transformers"; R1-S part 5c), and the seller's
    // order transformer for the recipient of the shop's own shop order, opened on
    // `getShopOrder` within the 07 §5.2 window, and the name's initial of the masked
    // form (07 §5.5 `ShopOrderSellerTransformer`; R1-S part 6a); and the
    // order's text reader for the number of the "order placed" text.
    {
      name: 'field-decrypter-allowlist',
      comment: 'Only the docs/07 §5.5 allowlist imports the field decrypter (T-SEC-034)',
      severity: 'error',
      from: {
        path: '^(app|start|database)/',
        pathNot: [
          '^app/modules/platform/crypto/',
          '^app/modules/logistics/providers/courier_accounts\\.ts$',
          '^app/modules/orders/jobs/book_courier_shipment\\.ts$',
          '^app/transformers/seller/logistics_transformer\\.ts$',
          '^app/modules/identity/internal/totp_secret\\.ts$',
          '^app/transformers/identity/address_transformer\\.ts$',
          '^app/transformers/seller/shop_transformer\\.ts$',
          '^app/modules/identity/internal/address_phone\\.ts$',
          '^app/modules/identity/internal/address_destination\\.ts$',
          '^app/modules/identity/internal/address_snapshot\\.ts$',
          '^app/transformers/orders/customer_order_transformer\\.ts$',
          '^app/transformers/seller/shop_order_seller_transformer\\.ts$',
          '^app/modules/orders/internal/order_text\\.ts$',
        ],
      },
      to: { path: '^app/modules/platform/crypto/field_decrypter\\.ts$' },
    },
    // Unresolvable imports would hide every rule above.
    {
      name: 'not-to-unresolvable',
      comment: 'An import that cannot be resolved escapes every rule',
      severity: 'error',
      from: { path: '^(app|start|database)/' },
      to: { couldNotResolve: true },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.json' },
    combinedDependencies: false,
    // extensionAlias and the package.json `imports` field (#models/* and the
    // like) live there, because enhancedResolveOptions cannot hold them.
    webpackConfig: {
      fileName: require('node:path').join(__dirname, 'architecture', 'depcruise_resolve.cjs'),
    },
    skipAnalysisNotInRules: true,
  },
}
