import { useEffect, useState } from 'react'

/*
 * Whether the storefront header still lies over the home hero (docs/08 §2.7):
 * true from the server on a page with the hero, false once the hero has
 * scrolled out from under it. Without JavaScript the header is not sticky
 * there, so it leaves with the photos.
 */
export function useOverHero(onHero: boolean) {
  const [past, setPast] = useState(false)
  useEffect(() => {
    if (!onHero) return
    const update = () => {
      const hero = document.querySelector('[data-hero]')
      const header = document.querySelector('[data-sticky-header]')
      setPast(
        !hero ||
          !header ||
          hero.getBoundingClientRect().bottom <= header.getBoundingClientRect().bottom
      )
    }
    const first = requestAnimationFrame(update)
    window.addEventListener('scroll', update, { passive: true })
    window.addEventListener('resize', update)
    return () => {
      cancelAnimationFrame(first)
      window.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
    }
  }, [onHero])
  return onHero && !past
}
