import router from '@adonisjs/core/services/router'
import { PUBLIC_ID_PATTERN } from '#modules/catalog/queries'

const LocationsController = () =>
  import('#controllers/api/v1/public/logistics/locations_controller')
const CatalogController = () => import('#controllers/api/v1/public/catalog/catalog_controller')
const PublicShopsController = () => import('#controllers/api/v1/public/shops/shops_controller')

/*
 * Public JSON operations (docs/06 §13.2), open to anyone, signed in or not:
 * no `auth` and no `guest`. M1 part 6b adds the address cascades
 * (`listProvinces`, `listDistricts`, `listLocalLevels`), which the API
 * limits middleware charges to `catalog_ip` per client network (06 §9.1);
 * R1-S part 3a adds the category tree and the filterable attributes
 * (`listCategories`, `listAttributes`), on `catalog_ip` too, and part 3b
 * the listing (`listProducts`), and part 3c the product (`getProduct`); FR-SHOP-016
 * adds the public shop (`getPublicShop`); the agreement read comes with its part. Route
 * names are the operationIds (docs/09 §3.3).
 */
router
  .group(() => {
    router.get('/locations/provinces', [LocationsController, 'listProvinces']).as('listProvinces')
    router.get('/locations/districts', [LocationsController, 'listDistricts']).as('listDistricts')
    router
      .get('/locations/local-levels', [LocationsController, 'listLocalLevels'])
      .as('listLocalLevels')
    router
      .post('/locations/address-lookup', [LocationsController, 'lookUpAddress'])
      .as('lookUpAddress')
    router.post('/locations/place-search', [LocationsController, 'searchPlaces']).as('searchPlaces')
    router.get('/catalog/categories', [CatalogController, 'listCategories']).as('listCategories')
    router.get('/catalog/attributes', [CatalogController, 'listAttributes']).as('listAttributes')
    router.get('/catalog/products', [CatalogController, 'listProducts']).as('listProducts')
    router
      .get('/catalog/products/:publicId', [CatalogController, 'getProduct'])
      .as('getProduct')
      .where('publicId', { match: PUBLIC_ID_PATTERN })
    router.get('/shops/:shopSlug', [PublicShopsController, 'getPublicShop']).as('getPublicShop')
  })
  .prefix('/api/v1')
