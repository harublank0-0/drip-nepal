import { client } from '~/client'
import { StrictMode, type ComponentType } from 'react'
import ReactDOMServer from 'react-dom/server'
import { createInertiaApp, type usePage } from '@inertiajs/react'
import { TuyauProvider } from '@adonisjs/inertia/react'
import { resolvePageComponent } from '@adonisjs/inertia/helpers'
import { layoutFor } from '~/layouts/layout_for'
import { loadCatalogsFor } from '~/lib/i18n'
import { pageTitle, shopUnreadOf } from '@shared/ui/page_title'

const appName = import.meta.env.VITE_APP_NAME || 'Drip Nepal'

// The page object Inertia hands the SSR entry (the type usePage returns).
export default function render(page: ReturnType<typeof usePage>) {
  return createInertiaApp({
    page,
    title: (title, current) => pageTitle(title, appName, shopUnreadOf(current.props)),
    render: ReactDOMServer.renderToString,
    // Inertia 3.11's resolver type takes the component; the adapter's helper
    // returns its module.
    resolve: async (name) => {
      // The page's surface catalog first (auth.json for the auth pages,
      // shared/i18n/surface_catalogs.ts), as inertia/app.tsx loads it in the browser.
      await loadCatalogsFor(name)
      const resolved = await resolvePageComponent(
        `./pages/${name}.tsx`,
        // Only the server-rendered surfaces of config/inertia.ts (docs/09 §13.8 rule 4).
        import.meta.glob<{ default: ComponentType }>(
          [
            './pages/storefront/**/*.tsx',
            './pages/auth/**/*.tsx',
            './pages/payments/**/*.tsx',
            './pages/errors/**/*.tsx',
          ],
          { eager: true }
        ),
        await layoutFor(name)
      )
      return resolved.default
    },
    setup: ({ App, props }) => {
      return (
        <StrictMode>
          <TuyauProvider client={client}>
            <App {...props} />
          </TuyauProvider>
        </StrictMode>
      )
    },
  })
}
