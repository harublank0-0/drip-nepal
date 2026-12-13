import { t } from '~/lib/i18n'

/*
 * The wordmark (docs/08 §1.1, §5.3): the brand name (`common.brand`,
 * "DripNepal") in capitals in the display face, its first word bold and the
 * rest light, so the one-word name still reads as two parts without a space.
 * The visible letters are decoration; the name is given once as text to
 * assistive technology by the element that wraps it, or hidden with the
 * decoration where it repeats the name.
 */
// The second word on the page: crimson, and heavier because a thin red reads as faded. Over
// the home page's photos it is white with the rest, where crimson would not read.
const ON_PAGE = 'text-logo font-semibold over-hero:text-inherit over-hero:font-light'

export function Wordmark({
  className = '',
  secondClassName = ON_PAGE,
}: {
  className?: string
  // The second word's look on a band of another colour (the footer).
  secondClassName?: string
}) {
  const [first, ...rest] = t('common.brand').split(/(?=\p{Lu})/u)
  return (
    <span aria-hidden="true" className={`font-display uppercase ${className}`}>
      <span className="font-bold">{first}</span>
      <span className={secondClassName}>{rest.join('')}</span>
    </span>
  )
}
