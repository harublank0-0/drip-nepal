import { Link } from '@adonisjs/inertia/react'
import { useStorefront } from '~/hooks/use_storefront'
import { t } from '~/lib/i18n'

/*
 * The black notice bar above the storefront header (docs/08 §2.7, §1.1;
 * redesign 2): one true fact about buying here, cash on delivery, and the way
 * to a guest's order (`/track`, or the store's own tracking page inside a store), in a labelled `aside` so it sits in a
 * landmark. It is server-rendered and holds no state, so it costs no
 * JavaScript beyond its markup. On the black band the focus
 * indicator is the band's own ink (`--inverse-foreground`, 08 §5.2).
 */
export function NoticeBar() {
  const { paths } = useStorefront()
  return (
    <aside
      aria-label={t('common.notice.label')}
      className="bg-inverse text-inverse-foreground text-sm"
    >
      <div className="mx-auto flex min-h-9 max-w-7xl flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-1.5 md:px-6 lg:px-8">
        <p>{t('common.notice.cod')}</p>
        <Link
          href={paths.track()}
          className="focus-visible:outline-inverse-foreground rounded-sm underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          {t('common.footer.track')}
        </Link>
      </div>
    </aside>
  )
}
