'use client';

/**
 * How the interest on one late invoice was worked out (Inflect Business P31):
 * each half-year with its rate and where the rate was read, and inside it each
 * stretch of days on the amount still owed then. Where there is no figure, the
 * reason stands in its place.
 */
import { formatDate } from '@inflect/ui/lib/format-date';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { hasNoFigure, sumText, type ReceivableDetailWire } from '@/lib/erp/collection-ui';
import { Facts, SheetSection } from '../_shared/RecordSheet';
import { useReceivableWords } from './use-receivable-words';

export function InterestBreakdown({ item, onRecordRate }: { item: ReceivableDetailWire; onRecordRate: ((fromDay: string) => void) | null }) {
    const { t, halfYear, amount, rate } = useReceivableWords();
    const { charge } = item;
    const missing = charge.missingHalfYears[0];
    return (
        <SheetSection id="erp-receivable-interest" title={t('erp.receivables.interest.title')} hint={t('erp.receivables.interest.hint')}>
            {hasNoFigure(charge.outcome) && (
                <InlineNotice variant={charge.outcome === 'RATE_MISSING' ? 'warning' : 'info'} id="erp-receivable-no-figure">
                    {t(`erp.receivables.why.${charge.outcome}`, { halfYears: charge.missingHalfYears.map(halfYear).join(', ') })}
                </InlineNotice>
            )}
            {charge.outcome === 'RATE_MISSING' && missing && onRecordRate && (
                <Button variant="secondary" size="sm" id="erp-receivable-record-rate" onClick={() => onRecordRate(missing)}>
                    {t('erp.receivables.rates.record')}
                </Button>
            )}
            {charge.outcome === 'NOT_LATE' && <p className="text-sm text-content-muted">{t('erp.receivables.why.NOT_LATE')}</p>}
            {charge.segments.length > 0 && (
                <ul className="space-y-default" id="erp-receivable-segments">
                    {charge.segments.map((s) => (
                        <ShadedRow as="li" key={`${s.halfYear}-${s.fromDay}`} className="space-y-tight text-sm">
                            <p className="flex flex-wrap items-baseline justify-between gap-compact">
                                <span className="font-medium text-content-emphasis">{halfYear(s.halfYear)}</span>
                                <span className="tabular-nums text-content-emphasis">{amount(s.amount, 'EUR')}</span>
                            </p>
                            <p className="text-content-muted">
                                {t('erp.receivables.interest.rate', { main: rate(s.mainRate), yearly: rate(s.yearlyRate) })}{' '}
                                <a href={s.source} target="_blank" rel="noopener noreferrer" className="text-content-info hover:underline">{t('erp.receivables.interest.source')}</a>
                            </p>
                            {s.parts.map((p) => (
                                <p key={p.fromDay} className="tabular-nums text-content-default">
                                    {t('erp.receivables.interest.part', { from: formatDate(p.fromDay), to: formatDate(p.toDay), days: p.days, owed: amount(p.owed, 'EUR'), rate: rate(s.yearlyRate) })}
                                </p>
                            ))}
                        </ShadedRow>
                    ))}
                </ul>
            )}
            {item.charge.daysNotCalculated > 0 && <p className="text-sm text-content-muted">{t('erp.receivables.interest.notCalculated', { count: item.charge.daysNotCalculated })}</p>}
            {(charge.interest !== null || charge.cost !== null) && charge.outcome !== 'NOT_LATE' && (
                <Facts
                    id="erp-receivable-charge"
                    rows={[
                        [t('erp.receivables.interest.total'), charge.interest === null ? t('erp.receivables.interest.none') : amount(charge.interest, 'EUR')],
                        [t('erp.receivables.interest.cost'), charge.cost === null ? null : amount(charge.cost, 'EUR')],
                        ...(charge.interest !== null && charge.cost !== null ? [[t('erp.receivables.interest.together'), <strong key="sum">{amount(sumText(charge.interest, charge.cost), 'EUR')}</strong>] as const] : []),
                    ]}
                />
            )}
        </SheetSection>
    );
}
