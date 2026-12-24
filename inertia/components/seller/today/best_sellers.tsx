import { Link } from '@adonisjs/inertia/react'
import { formatWorkspaceNPR } from '@shared/format/money'
import { isRunningLow, isSoldOut } from '@shared/ui/shop_stock_table'
import { t } from '~/lib/i18n'
import { LinePhoto } from '~/components/seller/line_photo'

/*
 * The sizes that sold most units in the chosen period and channel (docs/08 §2.5 root row; 01
 * AC-FR-SHOP-017-14), each with what it brought in and what is left of it now. A row opens that
 * size's own stock page, where it is restocked. The words are today's, not the order's: they lead to
 * the stock of now.
 */
export type BestSellers = {
  low_stock_threshold: number
  items: {
    variant_id: string
    title: string
    label: string
    is_default: boolean
    sku: string
    status: 'active' | 'archived'
    photo: { src: string; srcset: string } | null
    units: number
    net_sales: { amount_minor: number; currency: string }
    available: number
  }[]
}

export function BestSellersList({ shopSlug, best }: { shopSlug: string; best: BestSellers }) {
  return (
    <section aria-labelledby="best-heading" className="bg-card rounded-md border">
      <h2 id="best-heading" className="px-4 pt-4 pb-2 font-medium">
        {t('seller.today.best_heading')}
      </h2>
      {best.items.length === 0 ? (
        <p className="text-muted-foreground px-4 pb-4 text-sm">{t('seller.today.best_none')}</p>
      ) : (
        <ol className="divide-y border-t">
          {best.items.map((size) => (
            <li
              key={size.variant_id}
              className="hover:bg-accent focus-within:bg-accent relative flex items-start gap-3 px-4 py-3 md:items-center"
            >
              <LinePhoto photo={size.photo} className="w-12" />
              <div className="grid min-w-0 flex-1 gap-x-4 gap-y-1 md:grid-cols-[minmax(0,1fr)_7rem_9rem_10rem] md:items-center">
                <div className="min-w-0">
                  <Link
                    route="seller.inventory.history"
                    routeParams={{ shopSlug, variantId: size.variant_id }}
                    className="text-link line-clamp-2 font-medium wrap-anywhere underline underline-offset-4 after:absolute after:inset-0"
                  >
                    {size.title}
                  </Link>
                  <p className="text-muted-foreground text-sm wrap-anywhere">
                    {size.is_default ? size.sku : size.label}
                  </p>
                </div>
                <p className="font-medium tabular-nums md:text-end">
                  {t('seller.today.best_units', { count: size.units })}
                </p>
                <p className="whitespace-nowrap tabular-nums md:text-end">
                  {formatWorkspaceNPR(size.net_sales.amount_minor)}
                </p>
                <Left size={size} threshold={best.low_stock_threshold} />
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}

function Left({ size, threshold }: { size: BestSellers['items'][number]; threshold: number }) {
  if (size.status === 'archived') {
    return <p className="text-muted-foreground text-sm">{t('seller.stock.archived')}</p>
  }
  if (isSoldOut(size)) {
    return <p className="text-destructive text-sm">{t('seller.stock.out_of_stock')}</p>
  }
  return (
    <p className="text-sm tabular-nums">
      {t('seller.today.best_left', { count: size.available })}
      {isRunningLow(size, threshold) && (
        <span className="text-warning block">{t('seller.stock.running_low')}</span>
      )}
    </p>
  )
}
