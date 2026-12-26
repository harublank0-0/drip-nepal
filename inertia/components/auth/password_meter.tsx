import { passwordStrength } from '@shared/ui/password_strength'
import { t } from '~/lib/i18n'
import { cn } from '~/lib/utils'

/*
 * The strength of a new password as four bars and a word (docs/08 §3.1 "Sign up"), under its
 * field while it holds one. The word says it, so the colour is never the only signal; it is not
 * announced as the user types, because the field's own help and rule say what is needed.
 */
const LEVELS = [1, 2, 3, 4] as const
const FILL = { 1: 'bg-destructive', 2: 'bg-warning', 3: 'bg-success/60', 4: 'bg-success' } as const

export function PasswordMeter({ password }: { password: string }) {
  const strength = passwordStrength(password)
  if (strength === 0) return null
  const words = {
    1: t('auth.signup.strength_weak'),
    2: t('auth.signup.strength_fair'),
    3: t('auth.signup.strength_good'),
    4: t('auth.signup.strength_strong'),
  }
  return (
    <div className="mt-2 flex flex-col gap-1">
      <div aria-hidden="true" className="flex h-1 gap-1">
        {LEVELS.map((level) => (
          <span
            key={level}
            className={cn(
              'flex-1 rounded-full transition-colors',
              level <= strength ? FILL[strength] : 'bg-border'
            )}
          />
        ))}
      </div>
      <p className="text-muted-foreground text-xs">{words[strength]}</p>
    </div>
  )
}
