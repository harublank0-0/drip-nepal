import { t } from '~/lib/i18n'

/*
 * What a settlement would say besides the cash (docs/08 §2.5 `/finance`; 01 AC-FR-SHOP-017-8, -17):
 * what a courier has passed on and charged, DripNepal's fees, the money paid back and the payouts.
 * No table holds them before the ledger (05 §7), so each says so, with why, and never a number.
 */
const NOT_RECORDED = [
  'seller.finance.settlement.passed_on',
  'seller.finance.settlement.courier_charges',
  'seller.finance.settlement.fees',
  'seller.finance.settlement.refunds',
  'seller.finance.settlement.paid_out',
] as const

export function Settlement() {
  return (
    <section
      aria-labelledby="settlement-heading"
      className="bg-card max-w-xl rounded-md border p-4 text-sm"
    >
      <h2 id="settlement-heading" className="text-base font-medium">
        {t('seller.finance.settlement_heading')}
      </h2>
      <p className="text-muted-foreground mt-1">{t('seller.finance.settlement_why')}</p>
      <dl className="mt-2 divide-y">
        {NOT_RECORDED.map((label) => (
          <div key={label} className="flex items-baseline justify-between gap-3 py-2">
            <dt>{t(label)}</dt>
            <dd className="text-muted-foreground">{t('seller.today.cash.unavailable')}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}
