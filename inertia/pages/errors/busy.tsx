import { ErrorScreen } from '~/components/errors/error_screen'
import { Button } from '~/components/ui/button'
import { t } from '~/lib/i18n'

/*
 * 503 `SERVICE_BUSY` (docs/08 §8.3): more visitors than the server can answer at once
 * (docs/07 TM-24). Nothing failed, so it carries no reference. It never reloads by itself: many
 * waiting tabs would come back together.
 */
export default function Busy() {
  return (
    <ErrorScreen title={t('errors.busy.title')} heading={t('errors.busy.heading')}>
      <p className="text-muted-foreground">{t('errors.busy.body')}</p>
      <Button className="self-start" onClick={() => window.location.reload()}>
        {t('errors.busy.retry')}
      </Button>
    </ErrorScreen>
  )
}
