import { useEffect, useRef, useState } from 'react'
import { ChevronDownIcon } from 'lucide-react'
import { Link } from '@adonisjs/inertia/react'
import { formatWorkspaceNPR } from '@shared/format/money'
import { t } from '~/lib/i18n'
import { Button } from '~/components/ui/button'
import type { Money } from '~/components/seller/today/day_text'

/*
 * What each product sold in the period, the most units first (docs/08 §2.5 `/reports`; 01
 * FR-SHOP-017): every product opens to its sizes, and a size to its stock. The products add up to the
 * period's units and net sales; one whose every unit came back sold nothing and is not here.
 */
export type ReportProduct = {
  product_id: string
  title: string
  units: number
  net_sales: Money
  sizes: {
    variant_id: string
    label: string
    sku: string
    is_default: boolean
    units: number
    net_sales: Money
  }[]
}

const FIRST_PRODUCTS = 10

function Figures({ units, netSales }: { units: number; netSales: Money }) {
  return (
    <span className="flex shrink-0 flex-col items-end tabular-nums md:flex-row md:gap-6">
      <span className="md:w-24 md:text-end">{t('seller.today.best_units', { count: units })}</span>
      <span className="whitespace-nowrap md:w-36 md:text-end">
        {formatWorkspaceNPR(netSales.amount_minor)}
      </span>
    </span>
  )
}

export function ProductsSold({
  shopSlug,
  products,
}: {
  shopSlug: string
  products: ReportProduct[]
}) {
  const [all, setAll] = useState(false)
  const shown = all ? products : products.slice(0, FIRST_PRODUCTS)
  // "Show all" goes when it is pressed, so the first product it brought takes its focus.
  const next = useRef<HTMLElement>(null)
  useEffect(() => {
    if (all) next.current?.focus()
  }, [all])
  return (
    <section aria-labelledby="products-heading" className="bg-card rounded-md border">
      <h2 id="products-heading" className="px-4 py-3 font-medium">
        {t('seller.reports.products_heading')}
      </h2>
      {products.length === 0 ? (
        <p className="text-muted-foreground px-4 pb-4 text-sm">{t('seller.today.best_none')}</p>
      ) : (
        <ol className="divide-y border-t text-sm">
          {shown.map((product, index) => (
            <li key={product.product_id}>
              <details className="group">
                <summary
                  ref={index === FIRST_PRODUCTS ? next : undefined}
                  className="hover:bg-accent flex min-h-11 cursor-pointer list-none items-start gap-3 px-4 py-3 [&::-webkit-details-marker]:hidden"
                >
                  <ChevronDownIcon
                    aria-hidden="true"
                    className="mt-0.5 size-4 shrink-0 -rotate-90 group-open:rotate-0"
                  />
                  <span className="line-clamp-2 min-w-0 flex-1 font-medium wrap-anywhere">
                    {product.title}
                  </span>
                  <Figures units={product.units} netSales={product.net_sales} />
                </summary>
                <ul className="bg-muted/40 divide-y border-t">
                  {product.sizes.map((size) => (
                    <li
                      key={size.variant_id}
                      className="flex min-h-11 items-start gap-3 py-3 pr-4 pl-11"
                    >
                      <span className="min-w-0 flex-1 wrap-anywhere">
                        <Link
                          route="seller.inventory.history"
                          routeParams={{ shopSlug, variantId: size.variant_id }}
                          className="text-link underline underline-offset-4"
                        >
                          {size.is_default ? size.sku : size.label}
                        </Link>
                        {!size.is_default && (
                          <span className="text-muted-foreground block text-xs">{size.sku}</span>
                        )}
                      </span>
                      <Figures units={size.units} netSales={size.net_sales} />
                    </li>
                  ))}
                </ul>
              </details>
            </li>
          ))}
        </ol>
      )}
      {shown.length < products.length && (
        <div className="border-t p-2">
          <Button
            type="button"
            variant="ghost"
            className="h-11 md:h-9"
            onClick={() => setAll(true)}
          >
            {t('seller.reports.show_all_products', { count: products.length })}
          </Button>
        </div>
      )}
    </section>
  )
}
