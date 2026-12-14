'use client';

/**
 * A quote's history (Inflect Business P06.3c): the current revision's
 * decisions, oldest first, with who decided, why, and for an acceptance how
 * and when the customer accepted; then every revision of the quote, newest
 * first, with its status as it stands today and its gross total.
 */
import { useLocale } from 'next-intl';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import { useCrmT } from '../../_shared/use-crm-ui';
import { formatQuoteMoney, QUOTE_STATUS_VARIANT, type QuoteDetailWire } from '../quote-ui';

export function QuoteHistoryPanel({
    detail,
    memberName,
}: {
    detail: QuoteDetailWire;
    memberName: (userId: string | null) => string | null;
}) {
    const t = useCrmT();
    const locale = useLocale();
    const { quote, revisions, current, decision } = detail;
    return (
        <div className="space-y-section" id="crm-quote-history">
            <section aria-labelledby="crm-quote-decisions-title" className="space-y-default">
                <Heading level={3} id="crm-quote-decisions-title">
                    {t('crm.quotes.history.decisionsTitle', { revision: current.revisionNumber })}
                </Heading>
                {decision.decisions.length === 0 ? (
                    <p className="text-sm text-content-muted">{t('crm.quotes.history.noDecisions')}</p>
                ) : (
                    <ol className="space-y-compact" id="crm-quote-decisions">
                        {decision.decisions.map((d) => (
                            <ShadedRow as="li" key={d.id} className="space-y-tight text-sm">
                                <p className="font-medium text-content-default">
                                    {t(`crm.quotes.decision.${d.action}.done`)} ·{' '}
                                    {t('crm.quotes.history.moved', {
                                        from: t(`crm.quotes.status.${d.fromStatus}`),
                                        to: t(`crm.quotes.status.${d.toStatus}`),
                                    })}
                                </p>
                                <p className="text-xs text-content-muted">
                                    {formatDateTime(d.createdAt)}
                                    {d.actorUserId ? ` · ${memberName(d.actorUserId) ?? ''}` : ` · ${t('crm.quotes.history.byServer')}`}
                                </p>
                                {d.reasonCode && (d.action === 'RETURN' || d.action === 'DECLINE') && (
                                    <p className="text-xs text-content-muted">{t(`crm.quotes.reason.${d.action}.${d.reasonCode}`)}</p>
                                )}
                                {d.acceptance && (
                                    <p className="text-xs text-content-muted">
                                        {t('crm.quotes.history.acceptance', {
                                            method: t(`crm.quotes.acceptanceMethod.${d.acceptance.method}`),
                                            when: formatDateTime(d.acceptance.customerAcceptedAt),
                                        })}
                                        {d.acceptance.signatoryName ? ` · ${d.acceptance.signatoryName}` : ''}
                                        {d.acceptance.reference ? ` · ${d.acceptance.reference}` : ''}
                                    </p>
                                )}
                                {d.note && <p className="whitespace-pre-wrap break-words text-content-default">{d.note}</p>}
                            </ShadedRow>
                        ))}
                    </ol>
                )}
            </section>
            <section aria-labelledby="crm-quote-revisions-title" className="space-y-default">
                <Heading level={3} id="crm-quote-revisions-title">
                    {t('crm.quotes.history.revisionsTitle')}
                </Heading>
                <ol className="space-y-compact" id="crm-quote-revisions">
                    {revisions.map((r) => (
                        <ShadedRow as="li" key={r.id} className="flex flex-wrap items-center justify-between gap-compact text-sm">
                            <span className="flex flex-wrap items-center gap-compact">
                                <span className="font-medium text-content-default">{t('crm.quotes.revisionLabel', { number: r.revisionNumber })}</span>
                                <StatusBadge variant={QUOTE_STATUS_VARIANT[r.effectiveStatus]} size="sm">
                                    {t(`crm.quotes.status.${r.effectiveStatus}`)}
                                </StatusBadge>
                                <span className="text-xs text-content-muted">
                                    {formatDate(r.createdAt)} · {t('crm.quotes.offer.validUntil', { date: formatDate(r.validUntil) })}
                                </span>
                            </span>
                            <span className="font-medium tabular-nums">{formatQuoteMoney(r.gross, quote.currency, locale)}</span>
                        </ShadedRow>
                    ))}
                </ol>
            </section>
        </div>
    );
}
