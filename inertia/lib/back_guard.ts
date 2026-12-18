import { createBackGuard } from '@shared/ui/back_guard'

/*
 * The back guard of the browser (docs/09 §13.12 rule 10; T-UI-074): the one listener that lets an
 * overlay that is not a page, such as the chat window, hold the Back button, and the controller it
 * asks (`shared/ui/back_guard.ts` has the rules and the reasons). `installBackGuard()` is called
 * once, in `inertia/app.tsx` before `createInertiaApp`, because Inertia adds its `popstate`
 * listener when the app starts and the browser runs the listeners of `window` in the order they
 * were added: a listener added when an overlay opens can never run before it. It is never removed
 * and does nothing while no overlay holds Back. It is not called on the server (`ssr.tsx`); the
 * module itself reads no browser global until a function runs, so a page that imports `backGuard`
 * renders there.
 */
export const backGuard = createBackGuard({
  push: () => window.history.pushState(window.history.state, '', window.location.href),
  back: () => window.history.back(),
  href: () => window.location.href,
  later: (run, delayMs) => {
    const timer = window.setTimeout(run, delayMs)
    return () => window.clearTimeout(timer)
  },
})

export function installBackGuard() {
  // In the capture phase too, for the browsers that order a window's own listeners by phase.
  window.addEventListener(
    'popstate',
    (event) => {
      if (backGuard.popstate()) event.stopImmediatePropagation()
    },
    true
  )
}
