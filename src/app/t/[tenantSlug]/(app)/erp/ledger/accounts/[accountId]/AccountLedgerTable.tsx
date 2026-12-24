'use client';

/**
 * The posted lines of one account (Inflect Business P15.3b), in ledger
 * order, each with its running balance in its currency. A row opens its
 * journal.
 */
import { useMemo } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { BulletList } from '@inflect/ui/components/ui/icons/glyphs';
import { EmptyState } from '@/components/ui/empty-state';
import { createColumns, DataTable } from '@/components/ui/table';
import { formatDate } from '@inflect/ui/lib/format-date';
import { ledgerAmountText } from '@/lib/erp/ledger-ui';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { useTenantContext } from '@/lib/tenant-context-provider';
import type { AccountLedgerItem } from './AccountLedgerClient';

export function AccountLedgerTable({ items }: { items: AccountLedgerItem[] }) {
    const t = useTranslations('modules');
    const locale = useLocale();
    const push = useGuardedPush();
    const { tenantSlug } = useTenantContext();
    const columns = useMemo(
        () =>
            createColumns<AccountLedgerItem>([
                {
                    id: 'entryDate',
                    header: t('erp.accountLedger.colDate'),
                    accessorFn: (r) => r.entryDate,
                    cell: ({ row }) => <span className="whitespace-nowrap">{formatDate(row.original.entryDate)}</span>,
                },
                {
                    id: 'journal',
                    header: t('erp.accountLedger.colJournal'),
                    accessorFn: (r) => r.journalNumber ?? 0,
                    cell: ({ row }) => (
                        <span className="whitespace-nowrap">{t('erp.accountLedger.journalNumber', { number: row.original.journalNumber ?? 0 })}</span>
                    ),
                },
                {
                    id: 'document',
                    header: t('erp.accountLedger.colDocument'),
                    accessorFn: (r) => r.documentRef ?? '',
                    cell: ({ row }) => <span className="text-content-muted">{row.original.documentRef ?? '—'}</span>,
                },
                {
                    id: 'memo',
                    header: t('erp.accountLedger.colMemo'),
                    accessorFn: (r) => r.memo ?? '',
                    cell: ({ row }) => <span className="line-clamp-1">{row.original.memo ?? '—'}</span>,
                },
                {
                    id: 'debit',
                    header: t('erp.accountLedger.colDebit'),
                    accessorFn: (r) => r.debit,
                    cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{ledgerAmountText(row.original.debit, row.original.currency, locale)}</span>,
                },
                {
                    id: 'credit',
                    header: t('erp.accountLedger.colCredit'),
                    accessorFn: (r) => r.credit,
                    cell: ({ row }) => <span className="whitespace-nowrap tabular-nums">{ledgerAmountText(row.original.credit, row.original.currency, locale)}</span>,
                },
                {
                    id: 'balance',
                    header: t('erp.accountLedger.colBalance'),
                    accessorFn: (r) => r.balance,
                    cell: ({ row }) => {
                        const b = row.original.balance;
                        const negative = b.startsWith('-');
                        const amount = ledgerAmountText(negative ? b.slice(1) : b, row.original.currency, locale);
                        if (amount === '—') return <span className="text-content-muted">—</span>;
                        return (
                            <span className="whitespace-nowrap tabular-nums">
                                {t(negative ? 'erp.accountLedger.creditSide' : 'erp.accountLedger.debitSide', { amount })}
                            </span>
                        );
                    },
                },
            ]),
        [t, locale],
    );
    return (
        <DataTable
            data={items}
            columns={columns}
            getRowId={(r) => r.lineId}
            selectionEnabled={false}
            onRowClick={(row) => push(`/t/${tenantSlug}/erp/journals/${row.original.journalId}`)}
            resourceName={(plural) => (plural ? t('erp.accountLedger.resourcePlural') : t('erp.accountLedger.resourceSingular'))}
            emptyState={<EmptyState icon={BulletList} title={t('erp.accountLedger.noPostings')} description={t('erp.accountLedger.noPostingsDesc')} />}
            data-testid="erp-account-ledger-table"
        />
    );
}
