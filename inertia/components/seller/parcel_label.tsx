import { PrinterIcon } from 'lucide-react'
import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { formatWorkspaceNPR } from '@shared/format/money'
import { parcelLabel, type LabelledOrder } from '@shared/ui/parcel_label'
import { t } from '~/lib/i18n'
import { Button } from '~/components/ui/button'

/*
 * The label a shop sticks on a parcel (01 AC-FR-FUL-001-5; 08 §2.5 `/orders/{shopOrderNumber}`).
 * "Print label" opens the browser's own print window, which also saves a PDF. The label is made
 * from what the order page already shows (07 §5.2: no list and no other page hands out contact),
 * and is offered only while `parcelLabel` gives one.
 *
 * It is in the page only to print: it stands beside the app in `<body>`, hidden on the screen, and
 * app.css prints it in place of the page. The next press of a button or a key on the page takes it
 * away, Ctrl+P's own key too, so another print prints the page. Not `afterprint`: a phone may say
 * that before it has drawn the page to print, or never. It holds no item names, because everyone who handles the parcel reads it, and no barcode,
 * because the courier's format is not known (12 note 180).
 */
export function PrintLabelButton({ order, shopName }: { order: LabelledOrder; shopName: string }) {
  const [printing, setPrinting] = useState(false)
  const label = parcelLabel(order)

  useEffect(() => {
    if (!printing) return
    const done = () => setPrinting(false)
    window.addEventListener('pointerdown', done, true)
    window.addEventListener('keydown', done, true)
    window.print()
    return () => {
      window.removeEventListener('pointerdown', done, true)
      window.removeEventListener('keydown', done, true)
    }
  }, [printing])

  if (label === null) return null
  const { recipient } = label
  return (
    <>
      <Button
        type="button"
        variant="outline"
        className="h-11 text-base md:h-9 md:text-sm"
        onClick={() => setPrinting(true)}
      >
        <PrinterIcon aria-hidden="true" />
        {t('seller.order.label.print')}
      </Button>
      {printing &&
        createPortal(
          <div className="parcel-label">
            <p className="parcel-label-from">{t('seller.order.label.from', { shop: shopName })}</p>
            <p className="parcel-label-number">{label.number}</p>
            <div className="parcel-label-to">
              <p>{t('seller.order.label.to')}</p>
              <p className="parcel-label-name">{recipient.name}</p>
              <p className="parcel-label-phone">{recipient.phone}</p>
              <p>{recipient.address.area_tole}</p>
              {recipient.address.street_landmark !== null && (
                <p>{recipient.address.street_landmark}</p>
              )}
              <p>
                {t('seller.order.ward', {
                  ward: recipient.address.ward_no,
                  local_level: recipient.address.local_level,
                })}
              </p>
              <p className="parcel-label-district">
                {t('seller.order.district', {
                  district: recipient.address.district,
                  province: recipient.address.province,
                })}
              </p>
            </div>
            <p className="parcel-label-cash">
              {label.cashMinor === null
                ? t('seller.order.label.no_cash')
                : t('seller.order.label.cash', { amount: formatWorkspaceNPR(label.cashMinor) })}
            </p>
            {label.courierName !== null && (
              <p>{t('seller.order.label.courier', { courier: label.courierName })}</p>
            )}
            {label.trackingNumber !== null && (
              <p className="parcel-label-tracking">
                {t('seller.order.label.tracking', { number: label.trackingNumber })}
              </p>
            )}
            <p>{t('seller.order.label.units', { count: label.units })}</p>
          </div>,
          document.body
        )}
    </>
  )
}
