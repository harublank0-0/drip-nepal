import { useEffect, type RefObject } from 'react'

/*
 * While a fixed bottom bar shows, its height is `--bottom-bar-h` on the root,
 * which `scroll-padding-bottom` uses so a focused field is not hidden behind it
 * (SC 2.4.11), and the layout's spacer (`h-bottom-bar`) keeps the footer's
 * links above it. A bar hidden by CSS has no height and publishes 0.
 */
export function useBottomBarHeight(ref: RefObject<HTMLElement | null>, shown: boolean) {
  useEffect(() => {
    const element = ref.current
    if (!shown || !element) return
    const root = document.documentElement
    const publish = () => root.style.setProperty('--bottom-bar-h', `${element.offsetHeight}px`)
    publish()
    const observer = new ResizeObserver(publish)
    observer.observe(element)
    return () => {
      observer.disconnect()
      root.style.removeProperty('--bottom-bar-h')
    }
  }, [ref, shown])
}
