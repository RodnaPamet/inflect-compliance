'use client';

/**
 * The current revision of a quote as offered (Inflect Business P06.3c): who
 * it is for and from, its terms, its lines and totals with the tax broken
 * down by rate, whether it needs an approval under the workspace's limits,
 * and its place in the finance queue once the customer accepted it, with
 * whether the issued invoice is paid, partly paid or unpaid. How much of it is
 * paid is finance's to read, and the card says so.
 *
 * Every figure is the server's stored one. A revision whose stored content
 * does not check out says so first: the server refuses every step on it.
 */
import Link from 'next/link';
import { useLocale } from 'next-intl';
import { ClipboardList, Send } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { useCrmHref, useCrmT } from '../../_shared/use-crm-ui';
import { QuoteLinesTable } from '../QuoteLinesTable';
import { ORDER_STATUS_VARIANT, orderPagePath, type OrderStatusValue } from '../../orders/order-ui';
import { formatQuoteMinor, formatQuoteMoney, type QuoteDetailWire } from '../quote-ui';

const PAYMENT_VARIANT = { UNPAID: 'warning', PARTIAL: 'info', PAID: 'success' } as const;

/** The issued invoice as everybody who sees the quote reads it: its payment state and as of when, never an amount. */
function InvoicePayment({ invoice }: { invoice: NonNullable<QuoteDetailWire['finance']['invoice']> }) {
    const t = useCrmT();
    const { payment, asOf, stale, voided } = invoice;
    const read = !voided && payment !== 'NOT_OBSERVED' ? payment : null;
    return (
        <div className="space-y-tight text-sm" id="crm-quote-invoice">
            <div className="flex flex-wrap items-center gap-compact">
                <span className="text-content-muted">{t('crm.quotes.finance.invoice')}</span>
                {voided || read ? (
                    <StatusBadge variant={read ? PAYMENT_VARIANT[read] : 'neutral'} size="sm">
                        {read ? t(`crm.finance.standing.payment.${read}`) : t('crm.reports.standing.VOID')}
                    </StatusBadge>
                ) : (
                    <span className="text-content-default">{t('crm.finance.standing.paymentNotObserved')}</span>
                )}
                {read && asOf && <span className="text-content-muted">{t('crm.quotes.finance.invoiceAsOf', { when: formatDateTime(asOf) })}</span>}
                {read && stale && <span className="text-content-warning">{t('crm.finance.standing.stale')}</span>}
            </div>
            {!voided && <p className="text-xs text-content-muted">{t('crm.common.financeSeesAmounts')}</p>}
        </div>
    );
}

export function QuoteOfferPanel({
    detail,
    offering,
    onOffer,
    onOpenOrder,
}: {
    detail: QuoteDetailWire;
    /** An offer to finance is on its way. */
    offering: boolean;
    onOffer: () => void;
    /** P10.1b: open a sales order for the current revision. */
    onOpenOrder: () => void;
}) {
    const t = useCrmT();
    const href = useCrmHref();
    const locale = useLocale();
    const { quote, current, decision, finance } = detail;
    const currency = current.currency;
    const buyer = current.buyer;
    const seller = current.seller;

    return (
        <div className="space-y-section" id="crm-quote-offer">
            {current.integrity !== 'VERIFIED' && (
                <InlineNotice variant="error" id="crm-quote-integrity">
                    {t(`crm.quotes.integrity.${current.integrity}`)}
                </InlineNotice>
            )}
            {decision.approval.required && (current.effectiveStatus === 'DRAFT' || current.effectiveStatus === 'PENDING_APPROVAL') && (
                <InlineNotice variant="info" id="crm-quote-approval">
                    {t('crm.quotes.approval.needed', {
                        reasons: decision.approval.reasons.map((r) => t(`crm.quotes.approvalReason.${r}`)).join(' · '),
                        limit: decision.approval.approvalDiscountPercent,
                    })}
                </InlineNotice>
            )}

            <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                <Card className="space-y-compact" data-testid="crm-quote-buyer">
                    <Heading level={3}>{t('crm.quotes.offer.buyer')}</Heading>
                    <Link href={href(`crm/accounts/${quote.accountId}`)} className="font-medium text-content-info hover:underline" id="crm-quote-buyer-name">
                        {buyer.name || quote.accountName}
                    </Link>
                    {buyer.identifiers.length > 0 && (
                        <ul className="space-y-tight text-sm">
                            {buyer.identifiers.map((i) => (
                                <li key={`${i.kind}-${i.jurisdiction}-${i.value}`} className="tabular-nums text-content-default">
                                    {t(`crm.accounts.identifierKind.${i.kind}`)} {i.jurisdiction} {i.value}
                                </li>
                            ))}
                        </ul>
                    )}
                    {buyer.contactName && <p className="text-sm text-content-default">{t('crm.quotes.offer.contact', { name: buyer.contactName })}</p>}
                    {buyer.billingAddress && <p className="whitespace-pre-wrap break-words text-sm text-content-muted">{buyer.billingAddress}</p>}
                </Card>
                <Card className="space-y-compact" data-testid="crm-quote-seller">
                    <Heading level={3}>{t('crm.quotes.offer.seller')}</Heading>
                    <p className="font-medium text-content-default">{seller.legalName}</p>
                    {seller.companyNumber && <p className="text-sm tabular-nums text-content-default">{t('crm.quotes.offer.companyNumber', { value: seller.companyNumber })}</p>}
                    {seller.vatNumber && <p className="text-sm tabular-nums text-content-default">{t('crm.quotes.offer.vatNumber', { value: seller.vatNumber })}</p>}
                    {seller.address && <p className="whitespace-pre-wrap break-words text-sm text-content-muted">{seller.address}</p>}
                </Card>
            </div>

            <section aria-labelledby="crm-quote-lines-title" className="space-y-default">
                <div className="flex flex-wrap items-baseline justify-between gap-compact">
                    <Heading level={3} id="crm-quote-lines-title">
                        {t('crm.quotes.form.lines')}
                    </Heading>
                    <p className="text-xs text-content-muted">
                        {t(`crm.quotes.basisNote.${current.priceBasis}`)} · {t('crm.quotes.offer.validUntil', { date: formatDate(current.validUntil) })}
                    </p>
                </div>
                <QuoteLinesTable lines={current.lines} currency={currency} />
                <dl className="ml-auto grid max-w-sm grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm" id="crm-quote-totals">
                    <dt className="text-content-muted">{t('crm.quotes.total.net')}</dt>
                    <dd className="text-right tabular-nums" id="crm-quote-net">
                        {formatQuoteMoney(current.net, currency, locale)}
                    </dd>
                    {current.taxBreakdown.map((b) => (
                        <div key={b.taxRateBp} className="contents">
                            <dt className="text-content-muted">{t('crm.quotes.total.taxAt', { rate: b.taxRatePercent })}</dt>
                            <dd className="text-right tabular-nums">{formatQuoteMoney(b.tax, currency, locale)}</dd>
                        </div>
                    ))}
                    <dt className="font-medium text-content-default">{t('crm.quotes.total.gross')}</dt>
                    <dd className="text-right font-semibold tabular-nums" id="crm-quote-gross">
                        {formatQuoteMoney(current.gross, currency, locale)}
                    </dd>
                </dl>
            </section>

            {(current.effectiveStatus === 'ACCEPTED' || finance.intent) && (
                <Card className="space-y-compact" data-testid="crm-quote-finance">
                    <Heading level={3}>{t('crm.quotes.finance.title')}</Heading>
                    {finance.intent ? (
                        <div className="flex flex-wrap items-center gap-compact text-sm" id="crm-quote-finance-intent">
                            <StatusBadge variant={finance.intent.status === 'HELD' ? 'warning' : 'info'} size="sm">
                                {t(`crm.quotes.finance.status.${finance.intent.status}`)}
                            </StatusBadge>
                            <span className="text-content-default">
                                {t('crm.quotes.finance.offeredAt', {
                                    when: formatDateTime(finance.intent.offeredAt),
                                    amount: formatQuoteMinor(finance.intent.grossMinor, finance.intent.currency, locale),
                                })}
                            </span>
                            {finance.intent.holdReasonCode && (
                                <span className="text-content-muted">{t(`crm.quotes.finance.holdReason.${finance.intent.holdReasonCode}`)}</span>
                            )}
                        </div>
                    ) : finance.offer.allowed ? (
                        <div className="space-y-compact">
                            <p className="text-sm text-content-muted">{t('crm.quotes.finance.offerHint')}</p>
                            <Button variant="secondary" size="sm" icon={<Send />} onClick={onOffer} loading={offering} disabled={offering} id="crm-quote-offer-finance">
                                {t('crm.quotes.finance.offer')}
                            </Button>
                        </div>
                    ) : (
                        finance.offer.refusal && (
                            <p className="text-sm text-content-muted" id="crm-quote-finance-refusal">
                                {t(`crm.quotes.finance.refusal.${finance.offer.refusal}`)}
                            </p>
                        )
                    )}
                    {finance.invoice && <InvoicePayment invoice={finance.invoice} />}
                    <div className="space-y-compact border-t border-border-subtle pt-compact" id="crm-quote-order">
                        <p className="text-sm text-content-muted">{t(`crm.quotes.order.policy.${finance.orderPolicy}`)}</p>
                        {finance.order ? (
                            <div className="flex flex-wrap items-center gap-compact text-sm">
                                <StatusBadge variant={ORDER_STATUS_VARIANT[finance.order.status as OrderStatusValue] ?? 'neutral'} size="sm">
                                    {t(`crm.orders.status.${finance.order.status}`)}
                                </StatusBadge>
                                <Link href={href(orderPagePath(finance.order.id))} className="text-content-emphasis hover:underline" id="crm-quote-order-link">
                                    {t('crm.quotes.order.view', { reference: finance.order.orderReference })}
                                </Link>
                            </div>
                        ) : finance.orderOpen.allowed ? (
                            <Button variant="secondary" size="sm" icon={<ClipboardList />} onClick={onOpenOrder} id="crm-quote-open-order">
                                {t('crm.quotes.order.open')}
                            </Button>
                        ) : (
                            finance.orderOpen.refusal &&
                            finance.orderOpen.refusal !== 'NOT_ACCEPTED' && (
                                <p className="text-sm text-content-muted" id="crm-quote-order-refusal">
                                    {t(`crm.quotes.order.refusal.${finance.orderOpen.refusal}`)}
                                </p>
                            )
                        )}
                    </div>
                    <p className="text-xs text-content-muted">{t('crm.quotes.finance.invoiceNote')}</p>
                </Card>
            )}
        </div>
    );
}
