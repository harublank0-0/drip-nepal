import { Head } from '@inertiajs/react'
import type { InertiaProps } from '~/types'
import { t } from '~/lib/i18n'
import { LogInForm } from '~/components/auth/log_in_form'

/*
 * `/login` (docs/08 §2.3, §3.1 "Sign up, log in"; 02 J-04 step 5), for
 * guests, server-rendered in the auth layout. The form signs in with
 * `logIn` and then goes where the server's `redirect_to` says
 * (log_in_form.tsx). `notice` is `account_suspended` after the account
 * check ended a suspended user's session on a page visit,
 * `deletion_requested` right after the user closed their account on
 * `/account/security` (M1 part 6a), else null.
 *
 * `password_changed` is never a server prop: `/reset-password` sets it on
 * its client-side visit here after a reset (02 J-18 step 4), so the form
 * says the password was changed. A reload drops it.
 */
type Props = InertiaProps<{
  notice: 'account_suspended' | 'deletion_requested' | null
  password_changed?: boolean
}>

export default function LogIn({ notice, password_changed }: Props) {
  return (
    <>
      <Head title={t('auth.login.title')} />
      <div className="space-y-6">
        <header className="space-y-2 sm:text-center">
          <h1
            tabIndex={-1}
            className="font-display text-3xl leading-tight font-semibold tracking-tight break-words outline-none"
          >
            {t('auth.login.heading')}
          </h1>
          <p className="text-muted-foreground">{t('auth.login.intro')}</p>
        </header>
        <LogInForm notice={notice} passwordChanged={password_changed === true} />
      </div>
    </>
  )
}
