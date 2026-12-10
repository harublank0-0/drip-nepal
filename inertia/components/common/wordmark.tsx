import { t } from '~/lib/i18n'

/*
 * The wordmark (docs/08 §1.1, §5.3): the brand name (`common.brand`,
 * "DripNepal") in capitals in the display face, its first word bold and the
 * rest light, so the one-word name still reads as two parts without a space.
 * The visible letters are decoration; the name is given once as text to
 * assistive technology by the element that wraps it, or hidden with the
 * decoration where it repeats the name.
 */
export function Wordmark({ className = '' }: { className?: string }) {
  const [first, ...rest] = t('common.brand').split(/(?=\p{Lu})/u)
  return (
    <span aria-hidden="true" className={`font-display uppercase ${className}`}>
      <span className="font-bold">{first}</span>
      <span className="font-light">{rest.join('')}</span>
    </span>
  )
}
