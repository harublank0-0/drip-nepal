import { DIALOG_LIVE_REGION_ATTRIBUTE, LIVE_REGION_IDS } from '~/lib/announce'

/*
 * The two live regions of docs/08 §7.4, rendered empty by the root layout
 * on the server and in the browser, so they exist before `announce`
 * (inertia/lib/announce.ts) writes into them. React renders no children
 * here, so it never overwrites what `announce` wrote.
 */
export function LiveRegions() {
  return (
    <>
      <div id={LIVE_REGION_IDS.polite} aria-live="polite" aria-atomic="true" className="sr-only" />
      <div
        id={LIVE_REGION_IDS.assertive}
        aria-live="assertive"
        aria-atomic="true"
        className="sr-only"
      />
    </>
  )
}

/*
 * The same pair inside a native modal `<dialog>` that changes the page while it is open: the
 * dialog makes the root layout's regions inert, and `announce` writes here instead while the
 * dialog is open. Render it with the dialog's content, so it exists before anything is written.
 */
export function DialogLiveRegions() {
  return (
    <>
      <div
        {...{ [DIALOG_LIVE_REGION_ATTRIBUTE]: 'polite' }}
        aria-live="polite"
        aria-atomic="true"
        className="sr-only"
      />
      <div
        {...{ [DIALOG_LIVE_REGION_ATTRIBUTE]: 'assertive' }}
        aria-live="assertive"
        aria-atomic="true"
        className="sr-only"
      />
    </>
  )
}
