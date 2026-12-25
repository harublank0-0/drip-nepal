import { ACCOUNT_LIMITS } from '#shared/constants/limits'

/*
 * How strong a new password looks, for the meter under the sign-up form's field (docs/08 §3.1): 0
 * without one, then 1 (weak) to 4 (strong). Length counts most, as in the password rule (docs/07
 * §3.7), and a few words are as good as symbols; one the server would refuse is always weak. It is
 * advice only: it never blocks the form.
 */
export type PasswordStrength = 0 | 1 | 2 | 3 | 4

const kinds = (password: string) =>
  [/\p{Ll}/u, /\p{Lu}/u, /\d/, /[^\p{L}\d]/u].filter((kind) => kind.test(password)).length

export function passwordStrength(password: string): PasswordStrength {
  const { min, max } = ACCOUNT_LIMITS.password
  if (password.length === 0) return 0
  // A few characters over and over are as easy to guess as a short password.
  if (password.length < min || password.length > max || new Set(password).size < 5) return 1
  const score = 2 + (password.length >= 14 ? 1 : 0) + (password.length >= 18 ? 1 : 0)
  return Math.min(4, score + (kinds(password) >= 3 ? 1 : 0)) as PasswordStrength
}
