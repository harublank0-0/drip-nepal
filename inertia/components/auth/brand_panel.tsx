import { CircleCheckIcon } from 'lucide-react'
import { t } from '~/lib/i18n'
import { Wordmark } from '~/components/common/wordmark'

/*
 * The brand's panel beside the sign-in forms from `lg` (docs/08 §2.3): the
 * wordmark, a line for someone who comes back (`returning`, on `/login`) or
 * for someone new, and three facts about an account here. A faint wash of the
 * brand's crimson with two thin circles that drift behind it, decoration only.
 * It is not a heading: the page's `<h1>` is the form's.
 */
export function BrandPanel({ returning }: { returning: boolean }) {
  const facts = returning
    ? [t('auth.panel.orders'), t('auth.panel.addresses'), t('auth.panel.cash')]
    : [t('auth.panel.cash'), t('auth.panel.delivery'), t('auth.panel.orders')]
  return (
    <aside
      aria-label={t('auth.panel.label')}
      className="from-primary/5 via-primary/10 to-background sticky top-0 hidden h-svh w-[45%] shrink-0 flex-col justify-center overflow-hidden bg-linear-to-br px-12 lg:flex xl:px-16"
    >
      <span
        aria-hidden="true"
        className="border-primary/15 animate-shape-drift absolute -top-32 -left-32 size-80 rounded-full border"
      />
      <span
        aria-hidden="true"
        className="border-primary/15 animate-shape-drift absolute -right-20 -bottom-40 size-96 rounded-full border [animation-direction:reverse]"
      />
      <div className="relative flex flex-col gap-8">
        <a
          href="/"
          className="text-foreground focus-visible:outline-ring self-start rounded-sm focus-visible:outline-2 focus-visible:outline-offset-4"
        >
          <Wordmark className="text-3xl leading-none" />
          <span className="sr-only">{t('common.brand')}</span>
        </a>
        <div className="flex flex-col gap-4">
          <p className="font-display text-4xl leading-tight font-semibold tracking-tight text-balance xl:text-5xl">
            {returning ? (
              <>
                {t('auth.panel.returning_heading')}{' '}
                <span aria-hidden="true">{t('auth.panel.wave')}</span>
              </>
            ) : (
              t('auth.panel.new_heading')
            )}
          </p>
          <p className="text-muted-foreground max-w-md text-lg">
            {returning ? t('auth.panel.returning_body') : t('auth.panel.new_body')}
          </p>
        </div>
        <ul className="flex flex-col gap-3">
          {facts.map((fact) => (
            <li key={fact} className="flex items-center gap-3 text-sm">
              <CircleCheckIcon aria-hidden="true" className="text-brand size-[1.125rem] shrink-0" />
              {fact}
            </li>
          ))}
        </ul>
      </div>
    </aside>
  )
}
