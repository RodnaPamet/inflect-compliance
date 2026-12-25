'use client';

/**
 * What a line of the checklist compares (Inflect Business P18): the ledger's
 * figure, the source's, and the difference. Figures that differ come first,
 * and the rest stay one click away rather than being left out. A figure whose
 * amounts would say what somebody earns shows only whether it matches.
 */
import { useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { ShadedRow } from '@/components/ui/shaded-row';
import { figureMatches } from '@/lib/erp/close/contract';
import { closeFigureKey, closeMoney, type CloseReadingWire } from '@/lib/erp/close/close-ui';

const SHOWN = 5;

export function FigureList({
    figures,
    itemCode,
    sourceStated = true,
}: {
    figures: CloseReadingWire['figures'];
    itemCode: string;
    /** False while nobody has stated the source's figures: they are missing then, not zero. */
    sourceStated?: boolean;
}) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const [all, setAll] = useState(false);
    const sorted = useMemo(() => [...figures].sort((a, b) => Number(figureMatches(a)) - Number(figureMatches(b))), [figures]);
    const differing = sorted.filter((f) => !figureMatches(f)).length;
    const shown = all ? sorted : sorted.slice(0, Math.max(SHOWN, Math.min(differing, SHOWN * 4)));
    if (figures.length === 0) return null;
    return (
        <div className="space-y-compact">
            <ul className="space-y-compact text-sm" data-testid={`erp-close-figures-${itemCode}`}>
                {shown.map((f) => {
                    // A bank statement states its own figure, whatever is still awaited for the accounts beside it.
                    const stated = sourceStated || f.figure === 'BANK_STATEMENT_BALANCE';
                    const differs = !figureMatches(f);
                    const amounts = f.ledgerMinor === null || f.sourceMinor === null || f.differenceMinor === null ? null : { ledger: f.ledgerMinor, source: f.sourceMinor, difference: f.differenceMinor };
                    return (
                        <ShadedRow as="li" key={`${f.figure}:${f.accountCode ?? ''}:${f.currency}`} className="space-y-tight">
                            <p className="text-content-emphasis">
                                {t(`erp.close.figure.${closeFigureKey(f.figure)}`)}
                                {f.accountCode && <span className="font-mono text-content-muted"> {f.accountCode}</span>}
                            </p>
                            {amounts ? (
                                <dl className="grid grid-cols-1 gap-tight tabular-nums md:grid-cols-3">
                                    <div>
                                        <dt className="text-xs text-content-muted">{t('erp.close.figures.ledger')}</dt>
                                        <dd className="text-content-default">{closeMoney(amounts.ledger, f.currency, locale)}</dd>
                                    </div>
                                    <div>
                                        <dt className="text-xs text-content-muted">{t('erp.close.figures.source')}</dt>
                                        <dd className="text-content-default">{stated ? closeMoney(amounts.source, f.currency, locale) : '—'}</dd>
                                    </div>
                                    <div>
                                        <dt className="text-xs text-content-muted">{t('erp.close.figures.difference')}</dt>
                                        <dd className={differs && stated ? 'font-medium text-content-error' : 'text-content-default'}>
                                            {stated ? closeMoney(amounts.difference, f.currency, locale) : '—'}
                                        </dd>
                                    </div>
                                </dl>
                            ) : (
                                <p className={differs ? 'font-medium text-content-error' : 'text-content-default'}>{t(differs ? 'erp.close.figures.differs' : 'erp.close.figures.matches')}</p>
                            )}
                        </ShadedRow>
                    );
                })}
            </ul>
            {figures.some((f) => f.withheld) && <p className="text-sm text-content-muted">{t('erp.close.figures.withheld')}</p>}
            {sorted.length > shown.length && (
                <Button variant="ghost" size="sm" onClick={() => setAll(true)} id={`erp-close-figures-all-${itemCode}`}>
                    {t('erp.close.figures.showAll', { count: sorted.length })}
                </Button>
            )}
        </div>
    );
}
