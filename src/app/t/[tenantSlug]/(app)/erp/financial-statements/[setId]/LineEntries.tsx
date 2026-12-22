'use client';

/**
 * The entries of one account in the year (Inflect Business P18.3), read a
 * page at a time, each opening its journal entry. The turnover above them is
 * the account's whole year, so the page can be held against it.
 */
import { useState } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { formatDate } from '@inflect/ui/lib/format-date';
import { ledgerAmountText } from '@/lib/erp/ledger-ui';
import { statementEntriesPath, type StatementEntriesWire } from '@/lib/erp/statements/statements-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantContext } from '@/lib/tenant-context-provider';

interface Asked {
    bookId: string;
    setId: string;
    line: string;
    accountId: string;
}

/** One page of entries; the last page on screen offers the next. */
function EntriesPage({ asked, cursor, first, last, onMore }: { asked: Asked; cursor: string | null; first: boolean; last: boolean; onMore: (cursor: string) => void }) {
    const t = useTranslations('modules.erp.financialStatements');
    const locale = useLocale();
    const { tenantSlug } = useTenantContext();
    const read = useTenantSWR<StatementEntriesWire>(statementEntriesPath(asked.bookId, asked.setId, asked.line, asked.accountId, cursor));
    if (read.error) return <InlineNotice variant="error">{t('loadFailed')}</InlineNotice>;
    if (!read.data) return <p className="text-sm text-content-muted">{t('line.loading')}</p>;
    const { currencies, items, nextCursor } = read.data;
    if (first && items.length === 0) return <p className="text-sm text-content-muted">{t('line.entriesEmpty')}</p>;
    return (
        <>
            {first && (
                <ul className="space-y-tight text-sm text-content-muted">
                    {currencies.map((c) => (
                        <li key={c.currency}>{t('line.turnover', { debit: ledgerAmountText(c.debit, c.currency, locale), credit: ledgerAmountText(c.credit, c.currency, locale) })}</li>
                    ))}
                </ul>
            )}
            <ul className="space-y-compact text-sm">
                {items.map((entry) => (
                    <ShadedRow as="li" key={entry.lineId} className="space-y-tight">
                        <div className="flex flex-wrap items-baseline justify-between gap-x-compact">
                            <Link href={`/t/${tenantSlug}/erp/journals/${entry.journalId}`} className="font-medium text-content-info hover:underline">
                                {t('line.entry', { number: String(entry.journalNumber) })}
                            </Link>
                            <span className="text-content-muted">{formatDate(entry.entryDate)}</span>
                        </div>
                        {(entry.documentRef || entry.memo) && <p className="break-words text-content-muted">{[entry.documentRef, entry.memo].filter(Boolean).join(' · ')}</p>}
                        <p className="tabular-nums text-content-default">
                            {t('line.sides', { debit: ledgerAmountText(entry.debit, entry.currency, locale), credit: ledgerAmountText(entry.credit, entry.currency, locale) })}
                        </p>
                    </ShadedRow>
                ))}
            </ul>
            {last && nextCursor && (
                <Button variant="secondary" size="sm" id="erp-statement-entries-more" onClick={() => onMore(nextCursor)}>
                    {t('line.more')}
                </Button>
            )}
        </>
    );
}

export function LineEntries(asked: Asked) {
    const [cursors, setCursors] = useState<Array<string | null>>([null]);
    return (
        <div className="space-y-compact" id="erp-statement-entries">
            {cursors.map((cursor, i) => (
                <EntriesPage key={cursor ?? 'first'} asked={asked} cursor={cursor} first={i === 0} last={i === cursors.length - 1} onMore={(next) => setCursors((had) => [...had, next])} />
            ))}
        </div>
    );
}
