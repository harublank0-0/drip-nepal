import { Component, type ReactNode } from 'react'
import { Button } from '~/components/ui/button'
import { t } from '~/lib/i18n'

/*
 * Holds a part of a page that loads on demand (`lazy`; docs/08 §4.3, §8.4; T-UI-083). When its
 * chunk does not load, on a bad connection or after a deploy that replaced it, `lazy` throws while
 * React draws, and without a boundary React takes the whole page away and leaves it blank. Here
 * only the part is lost: the message takes its place, or `fallback` where the page is whole
 * without the part.
 *
 * The way on is a reload, not a second try: `lazy` keeps its failure, and so do some browsers for
 * the same address, while a reload also brings the pages of the new deploy. A part that a press
 * opens over a page with typed text is better loaded first and shown once it is there, as
 * `ChatLauncher` does.
 */
export class LoadBoundary extends Component<
  { children: ReactNode; fallback?: ReactNode },
  { failed: boolean }
> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    const { children, fallback } = this.props
    if (!this.state.failed) return children
    if (fallback !== undefined) return fallback
    return (
      <div role="alert" className="flex flex-col items-start gap-3 text-sm">
        <p>{t('common.load.failed')}</p>
        <Button
          type="button"
          variant="outline"
          className="min-h-11 md:min-h-9"
          onClick={() => window.location.reload()}
        >
          {t('common.load.reload')}
        </Button>
      </div>
    )
  }
}
