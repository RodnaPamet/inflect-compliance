'use client';

/**
 * The lines of one entry of prior-year figures (Inflect Business P18.3),
 * grouped by statement, so the person approving it can hold it against the
 * filed statements.
 */
import { useLocale, useTranslations } from 'next-intl';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Sheet } from '@/components/ui/sheet';
import { Heading } from '@/components/ui/typography';
import { statementExact, statementLabel, type CatalogueWire, type ComparativeRow } from '@/lib/erp/statements/statements-ui';

export const STATEMENT_KINDS = ['BALANCE_SHEET', 'INCOME_STATEMENT', 'CASH_FLOW'] as const;

export function ComparativeFigures({ row, catalogue, failed, onClose }: { row: ComparativeRow; catalogue: CatalogueWire | null; failed: boolean; onClose: () => void }) {
    const t = useTranslations('modules.erp.financialStatements');
    const locale = useLocale();
    const amountOf = new Map(row.lines.map((l) => [l.line, l.amount]));
    const title = t('prior.cardTitle', { year: String(row.fiscalYear) });
    return (
        <Sheet
            open
            onOpenChange={(next) => {
                if (!next) onClose();
            }}
            size="lg"
            title={title}
        >
            <Sheet.Header title={title} description={t('prior.sheetDesc', { currency: row.sourceCurrency })} />
            <Sheet.Body>
                <div className="space-y-section" id="erp-statements-prior-sheet">
                    {failed && <InlineNotice variant="error">{t('loadFailed')}</InlineNotice>}
                    {catalogue &&
                        STATEMENT_KINDS.map((kind) => {
                            const lines = catalogue.lines.filter((l) => l.statement === kind && amountOf.has(l.code));
                            return (
                                <section key={kind} className="space-y-compact">
                                    <Heading level={3}>{t(`component.${kind}`)}</Heading>
                                    {lines.length === 0 ? (
                                        <p className="text-sm text-content-muted">{t('prior.notGiven')}</p>
                                    ) : (
                                        <ul className="space-y-tight text-sm">
                                            {lines.map((l) => (
                                                <li key={l.code} className="flex flex-wrap justify-between gap-x-compact">
                                                    <span className="min-w-0 text-content-default">{statementLabel(l.label, locale)}</span>
                                                    <span className="ml-auto tabular-nums text-content-emphasis">{statementExact(Math.round(Number(amountOf.get(l.code)) * 100), locale)}</span>
                                                </li>
                                            ))}
                                        </ul>
                                    )}
                                </section>
                            );
                        })}
                </div>
            </Sheet.Body>
        </Sheet>
    );
}
