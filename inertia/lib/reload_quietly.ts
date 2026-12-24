import { router } from '@inertiajs/react'

/*
 * Reads props of the page again when nobody asked for it, such as a list behind a form that is
 * left (docs/08 §8.3; T-UI-094). A read that fails, on the network or on the server, leaves the
 * page as it is: Inertia would otherwise show the error page in its place, and what is typed or
 * chosen on it would be gone.
 */
export function reloadQuietly(only: string[]) {
  router.reload({ only, onHttpException: () => false, onNetworkError: () => false })
}
