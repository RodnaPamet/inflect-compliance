'use client';

/**
 * The statements of one bank account (Inflect Business P20.3c): what was
 * read from files and from a feed, where two of them do not follow each
 * other, and the import of a new file. What an import did is said here: how
 * many lines were new, already held, or left for a person to decide.
 */
import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { formatDate } from '@inflect/ui/lib/format-date';
import { apiGet } from '@/lib/api-client';
import { bankAmountText, bankStatementsPath } from '@/lib/erp/bank-ui';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import type { BankReconciliationWire, BankStatementsWire } from './BankAccountClient';
import { StatementsTable } from './BankAccountTables';
import { ImportStatementModal, type ImportedStatement } from './ImportStatementModal';

export function StatementsPanel({
    account,
    statements,
    canImport,
    onImported,
    onReview,
}: {
    account: BankReconciliationWire['account'];
    statements: BankStatementsWire;
    canImport: boolean;
    onImported: () => void;
    onReview: () => void;
}) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const apiUrl = useTenantApiUrl();
    const [importing, setImporting] = useState(false);
    const [done, setDone] = useState<ImportedStatement | null>(null);
    // Pages read after the first, kept only while the first page ends where they began.
    const [more, setMore] = useState<{ after: string; items: BankStatementsWire['items']; next: string | null } | null>(null);
    const [loadingMore, setLoadingMore] = useState(false);
    const [moreFailed, setMoreFailed] = useState(false);
    const extra = more && more.after === statements.nextCursor ? more : null;
    const nextCursor = extra ? extra.next : statements.nextCursor;

    async function showMore() {
        if (!nextCursor || !statements.nextCursor) return;
        setLoadingMore(true);
        setMoreFailed(false);
        try {
            const page = await apiGet<BankStatementsWire>(apiUrl(bankStatementsPath(account.id, nextCursor)));
            setMore({ after: statements.nextCursor, items: [...(extra?.items ?? []), ...page.items], next: page.nextCursor });
        } catch {
            setMoreFailed(true);
        }
        setLoadingMore(false);
    }

    return (
        <div className="space-y-default">
            {canImport && (
                <div className="flex justify-end">
                    <Button variant="primary" icon={<Plus />} onClick={() => setImporting(true)} id="erp-bank-import">
                        {t('erp.bank.account.addStatement')}
                    </Button>
                </div>
            )}
            {done && (
                <InlineNotice variant={done.counts.review > 0 ? 'warning' : 'success'} id="erp-bank-import-done">
                    <span className="flex flex-wrap items-center gap-compact">
                        <span>
                            {done.replayed
                                ? t('erp.bank.account.importedBefore')
                                : t('erp.bank.account.imported', { new: done.counts.new, same: done.counts.same, review: done.counts.review })}
                        </span>
                        {done.counts.review > 0 && (
                            <Button variant="secondary" size="sm" onClick={onReview} id="erp-bank-import-review">
                                {t('erp.bank.account.openReview')}
                            </Button>
                        )}
                    </span>
                </InlineNotice>
            )}
            {statements.gaps.length > 0 && (
                <InlineNotice variant="warning" id="erp-bank-statement-gaps">
                    <span className="flex flex-col gap-tight">
                        <span>{t('erp.bank.account.gapsLead')}</span>
                        {statements.gaps.map((g) => (
                            <span key={`${g.afterStatementId}-${g.beforeStatementId}`}>
                                {t('erp.bank.account.gapLine', {
                                    from: formatDate(g.fromDay),
                                    to: formatDate(g.toDay),
                                    amount: bankAmountText(g.difference, account.currency, locale),
                                })}
                            </span>
                        ))}
                    </span>
                </InlineNotice>
            )}
            {statements.items.length === 0 ? (
                <InlineEmptyState title={t('erp.bank.account.noStatementTitle')} description={t('erp.bank.account.noStatementDesc')} />
            ) : (
                <StatementsTable rows={extra ? [...statements.items, ...extra.items] : statements.items} currency={account.currency} />
            )}
            {moreFailed && (
                <InlineNotice variant="error" id="erp-bank-statements-more-error">
                    {t('erp.bank.account.loadFailed')}
                </InlineNotice>
            )}
            {nextCursor && (
                <div className="flex justify-center">
                    <Button variant="secondary" onClick={() => void showMore()} loading={loadingMore} disabled={loadingMore} id="erp-bank-statements-more">
                        {t('erp.bank.account.showMore')}
                    </Button>
                </div>
            )}
            <ImportStatementModal
                account={account}
                open={importing}
                onClose={() => setImporting(false)}
                onDone={(result) => {
                    setImporting(false);
                    setDone(result);
                    onImported();
                }}
            />
        </div>
    );
}
