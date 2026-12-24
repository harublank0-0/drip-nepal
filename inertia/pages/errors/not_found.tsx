import { ErrorScreen } from '~/components/errors/error_screen'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'
import { t } from '~/lib/i18n'
import { useStorefront } from '~/hooks/use_storefront'
import { useControlSize } from '~/components/forms/control_size'
import { TOUCH_BUTTON } from '~/lib/forms'
import { cn } from '~/lib/utils'

/*
 * 404 (docs/08 §8.3): the same page for a missing resource and for one in
 * another shop's or customer's scope (docs/08 §8.5), so it says nothing
 * about which it was. Inside a store of its own (01 FR-SHOP-016) it searches that store and
 * leads back to it, as the header above it does.
 */
export default function NotFound() {
  const size = useControlSize()
  const { store, paths } = useStorefront()
  return (
    <ErrorScreen title={t('errors.not_found.title')} heading={t('errors.not_found.heading')}>
      <p className="text-muted-foreground">{t('errors.not_found.body')}</p>
      <form
        action={store ? paths.home : '/search'}
        method="get"
        role="search"
        className="flex gap-2"
      >
        <label htmlFor="not-found-search" className="sr-only">
          {t('errors.not_found.search_label')}
        </label>
        <Input
          id="not-found-search"
          name="q"
          type="search"
          placeholder={t('errors.not_found.search_label')}
          className={cn(size.box, size.text)}
        />
        <Button type="submit" className={TOUCH_BUTTON}>
          {t('errors.not_found.search_submit')}
        </Button>
      </form>
      <Button asChild variant="outline" className={cn(TOUCH_BUTTON, 'self-start')}>
        <a href={paths.home}>
          {store ? t('errors.not_found.store', { shop: store.name }) : t('errors.not_found.home')}
        </a>
      </Button>
    </ErrorScreen>
  )
}
