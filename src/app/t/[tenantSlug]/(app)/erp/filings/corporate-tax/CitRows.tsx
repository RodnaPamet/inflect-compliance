'use client';

/**
 * The lines of the annual return, in the form's own order (Inflect Business
 * P19): the line's number and code, what it is, the article it rests on,
 * where its amount came from, and the amount. The year's own page and an
 * approved packet print the same list.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Heading } from '@/components/ui/typography';
import { cn } from '@inflect/ui/lib/cn';
import { CIT_COLUMNS, citRowsShown, citSourceKey, isCitTotal } from '@/lib/erp/cit/cit-ui';
import type { CitRow, CitRowSource } from '@/lib/erp/cit/contract';
import { useRowLabel } from './use-row-label';

export function CitRows({
    rows,
    money,
    proofOf,
}: {
    rows: readonly CitRow[];
    money: (minor: string) => string;
    /** The document behind a stated amount, when the reader's page knows it. */
    proofOf?: (entryId: string) => string | null;
}) {
    const t = useTranslations('modules.erp.corporateTax');
    const labelOf = useRowLabel();
    const [all, setAll] = useState(false);
    const shown = citRowsShown(rows, all);
    const hidden = rows.length - citRowsShown(rows, false).length;

    function sourceText(source: CitRowSource): string {
        if (source.kind !== 'ENTRY') return t(`source.${citSourceKey(source)}`);
        const proof = source.entryId ? proofOf?.(source.entryId) : null;
        return proof ? t('source.entryWithProof', { proof }) : t('source.ENTRY');
    }

    return (
        <div className="space-y-default">
            {CIT_COLUMNS.map((column) => {
                const lines = shown.filter((r) => r.column === column);
                if (lines.length === 0) return null;
                return (
                    <section key={column} aria-labelledby={`erp-cit-column-${column}`} className="space-y-tight">
                        <Heading level={3} id={`erp-cit-column-${column}`}>
                            {t(`column.${column}`)}
                        </Heading>
                        <ul className="divide-y divide-border-subtle text-sm">
                            {lines.map((r) => {
                                const total = isCitTotal(r.code);
                                return (
                                    <li key={r.code} className={cn('flex flex-wrap items-baseline justify-between gap-x-default gap-y-tight py-2', r.parent && 'pl-4')} data-testid={`erp-cit-row-${r.code}`}>
                                        <div className="min-w-0 flex-1 basis-56">
                                            <p className={cn('break-words', total ? 'font-semibold text-content-emphasis' : 'text-content-default')}>{labelOf(r.code, r.label)}</p>
                                            <p className="text-xs text-content-muted">
                                                {t('rows.line', { number: r.number, code: r.code })}
                                                {r.article && ` · ${t('rows.article', { article: r.article })}`}
                                            </p>
                                            {r.sources.length > 0 && (
                                                <ul className="text-xs text-content-muted">
                                                    {r.sources.map((s, i) => (
                                                        <li key={i} className="break-words">
                                                            {r.sources.length > 1 ? t('rows.sourceAmount', { source: sourceText(s), amount: money(s.amountMinor) }) : sourceText(s)}
                                                        </li>
                                                    ))}
                                                </ul>
                                            )}
                                        </div>
                                        <p className={cn('ml-auto whitespace-nowrap tabular-nums', total ? 'font-semibold text-content-emphasis' : 'text-content-default')}>{money(r.amountMinor)}</p>
                                    </li>
                                );
                            })}
                        </ul>
                    </section>
                );
            })}
            {hidden > 0 && (
                <Button variant="ghost" size="sm" onClick={() => setAll((v) => !v)} aria-expanded={all} id="erp-cit-rows-all">
                    {all ? t('rows.filledOnly') : t('rows.showAll', { count: hidden })}
                </Button>
            )}
        </div>
    );
}
