import { itemLabel, noticeText, type FlaggedLine } from '@shared/ui/cart_notices'
import { t } from '~/lib/cart_text'
import { Button } from '~/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '~/components/ui/dialog'
import { RateLimitNotice } from '~/components/forms/rate_limit_notice'
import { noticeSentence } from '~/components/cart/cart_line'

/*
 * What "Checkout" opens while some line carries a blocking notice (docs/08
 * §11.3 "Checkout with flagged lines"; 02 AC-J03-04; R1-S part 4c): the
 * flagged lines with their notices, and two ways on. "Remove unavailable
 * items" removes every sold-out and unavailable line in one press (shown only
 * when there is one: a `price_changed` or `insufficient_stock` line is the
 * customer's to accept, change or remove), and "Review cart" closes the dialog
 * and puts focus on the summary at the top of the cart (`onReview`; the cart
 * screen moves it when the dialog has closed). The dialog's primitive keeps
 * focus inside it, gives it its name and description, and closes on Escape,
 * which returns focus to "Checkout". Opened only by a press, so it adds
 * nothing to the page's first load.
 */
export function CheckoutReviewDialog({
  open,
  onOpenChange,
  flagged,
  removable,
  pending,
  retryIn,
  problem,
  onRemoveUnavailable,
  onReview,
  onCloseAutoFocus,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  flagged: FlaggedLine[]
  // How many lines "Remove unavailable items" would remove.
  removable: number
  pending: boolean
  retryIn: number
  // Why the removal failed: the cart's own message is behind the dialog (08 §7.3).
  problem: string | null
  onRemoveUnavailable: () => void
  onReview: () => void
  onCloseAutoFocus: (event: Event) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent showCloseButton={false} onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle>{t('cart.dialog.title')}</DialogTitle>
          <DialogDescription>{t('cart.dialog.body', { count: flagged.length })}</DialogDescription>
        </DialogHeader>
        <ul className="flex flex-col gap-3 text-sm">
          {flagged.map(({ line, notices }) => (
            <li key={line.id}>
              <p className="font-medium">{itemLabel(line)}</p>
              <ul className="text-muted-foreground">
                {notices.map((notice) => {
                  const text = noticeText(notice, line)
                  return text ? <li key={notice.kind}>{noticeSentence(text)}</li> : null
                })}
              </ul>
            </li>
          ))}
        </ul>
        <RateLimitNotice seconds={retryIn} />
        {problem ? <p className="text-destructive text-sm">{problem}</p> : null}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onReview}>
            {t('cart.dialog.review')}
          </Button>
          {removable > 0 ? (
            <Button
              type="button"
              aria-disabled={pending || retryIn > 0 || undefined}
              className="aria-disabled:cursor-progress aria-disabled:opacity-50"
              onClick={onRemoveUnavailable}
            >
              {pending ? t('cart.dialog.removing') : t('cart.dialog.remove_unavailable')}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
