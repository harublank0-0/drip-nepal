import { type Data } from '@generated/data'
import { Head, usePage } from '@inertiajs/react'
import { type ReactNode } from 'react'
import { t } from '~/lib/i18n'

/*
 * The frame of the full-page error screens of docs/08 §8.3. Help is the
 * support contact the operator configured (config/storefront.ts); none is
 * shown when none is set. A visit from another page moves the focus to the heading
 * (08 §9.1), as in the layouts.
 */
export function ErrorScreen({
  title,
  heading,
  children,
}: {
  title: string
  heading: string
  children: ReactNode
}) {
  const { support } = usePage<Data.SharedProps>().props
  const help = support.email ? `mailto:${support.email}` : support.whatsapp

  return (
    <main
      id="main"
      tabIndex={-1}
      className="mx-auto flex min-h-svh w-full max-w-md flex-col justify-center gap-6 px-4 py-12 outline-none"
    >
      <Head title={title} />
      <h1
        tabIndex={-1}
        className="font-display text-3xl leading-tight font-semibold tracking-tight text-balance break-words outline-none"
      >
        {heading}
      </h1>
      {children}
      {help ? (
        <p className="text-sm text-muted-foreground">
          {t('common.support.need_help')}{' '}
          <a className="underline underline-offset-4" href={help}>
            {t('common.support.contact')}
          </a>
        </p>
      ) : null}
    </main>
  )
}
