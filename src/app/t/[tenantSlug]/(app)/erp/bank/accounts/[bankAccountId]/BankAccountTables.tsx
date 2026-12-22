'use client';

/**
 * The tables of one bank account (Inflect Business P20.3c): what is not in
 * the books yet, what only the books hold, the statements read, the first
 * lines of a file before it is imported, and how far a feed has read. Each
 * shows the server's rows in the order it gave them.
 */
import { useMemo } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns, DataTable } from '@/components/ui/table';
import { formatDate, formatDateTime } from '@inflect/ui/lib/format-date';
import type { previewErpBankStatement } from '@/app-layer/usecases/erp/bank-statements';
import { bankAmountText } from '@/lib/erp/bank-ui';
import type { Wire } from '@/lib/erp/ledger-ui';
import { useTenantHref } from '@/lib/tenant-context-provider';
import type { BankFeedWire, BankReconciliationWire, BankStatementsWire } from './BankAccountClient';

export type StatementPreviewWire = Wire<Awaited<ReturnType<typeof previewErpBankStatement>>>;
type OutstandingRow = BankReconciliationWire['outstanding'][number];
type OnlyInBooksRow = BankReconciliationWire['onlyInBooks'][number];
type StatementRow = BankStatementsWire['items'][number];
type PreviewRow = StatementPreviewWire['lines'][number];
type CheckpointRow = BankFeedWire['checkpoints'][number];

function useMoney(currency: string) {
    const locale = useLocale();
    return useMemo(
        () =>
            function money(text: string | null) {
                return <span className="whitespace-nowrap tabular-nums">{bankAmountText(text, currency, locale)}</span>;
            },
        [currency, locale],
    );
}

/** Transactions the books have not taken in by the day, whole or in part. */
export function OutstandingTable({ rows, currency }: { rows: OutstandingRow[]; currency: string }) {
    const t = useTranslations('modules');
    const money = useMoney(currency);
    const columns = useMemo(
        () =>
            createColumns<OutstandingRow>([
                { id: 'day', header: t('erp.bank.account.colDay'), accessorFn: (r) => r.bookingDay, cell: ({ row }) => <span className="whitespace-nowrap">{formatDate(row.original.bookingDay)}</span> },
                {
                    id: 'who',
                    header: t('erp.bank.account.colWho'),
                    accessorFn: (r) => r.payer ?? '',
                    cell: ({ row }) => (
                        <span className="flex flex-col">
                            <span className="text-content-default">{row.original.payer ?? '—'}</span>
                            <span className="line-clamp-2 max-w-md whitespace-normal break-words text-xs text-content-muted">{row.original.narrative ?? row.original.reference ?? ''}</span>
                        </span>
                    ),
                },
                { id: 'amount', header: t('erp.bank.account.colAmount'), accessorFn: (r) => r.amount, cell: ({ row }) => money(row.original.amount) },
                { id: 'outstanding', header: t('erp.bank.account.colOutstanding'), accessorFn: (r) => r.outstanding, cell: ({ row }) => money(row.original.outstanding) },
                {
                    id: 'why',
                    header: t('erp.bank.account.colWhy'),
                    accessorFn: (r) => String(r.postedLater),
                    cell: ({ row }) => <span className="text-content-muted">{t(row.original.postedLater ? 'erp.bank.account.postedLater' : 'erp.bank.account.notMatched')}</span>,
                },
            ]),
        [t, money],
    );
    return (
        <DataTable
            data={rows}
            columns={columns}
            getRowId={(r) => r.id}
            selectionEnabled={false}
            resourceName={(plural) => t(plural ? 'erp.bank.account.transactionPlural' : 'erp.bank.account.transactionSingular')}
            data-testid="erp-bank-outstanding-table"
        />
    );
}

/** Entries on the ledger account that came from no bank transaction. */
export function OnlyInBooksTable({ rows, currency }: { rows: OnlyInBooksRow[]; currency: string }) {
    const t = useTranslations('modules');
    const href = useTenantHref();
    const money = useMoney(currency);
    const columns = useMemo(
        () =>
            createColumns<OnlyInBooksRow>([
                { id: 'day', header: t('erp.bank.account.colDay'), accessorFn: (r) => r.entryDay, cell: ({ row }) => <span className="whitespace-nowrap">{formatDate(row.original.entryDay)}</span> },
                {
                    id: 'journal',
                    header: t('erp.bank.account.colJournal'),
                    accessorFn: (r) => r.journalNumber ?? 0,
                    cell: ({ row }) => (
                        <Link href={href(`/erp/journals/${row.original.journalId}`)} prefetch={false} className="text-content-emphasis underline">
                            {t('erp.bank.account.journalNumber', { number: row.original.journalNumber ?? '—' })}
                        </Link>
                    ),
                },
                { id: 'document', header: t('erp.bank.account.colDocument'), accessorFn: (r) => r.documentRef ?? '', cell: ({ row }) => <span className="text-content-muted">{row.original.documentRef ?? '—'}</span> },
                { id: 'amount', header: t('erp.bank.account.colAmount'), accessorFn: (r) => r.amount, cell: ({ row }) => money(row.original.amount) },
            ]),
        [t, href, money],
    );
    return (
        <DataTable
            data={rows}
            columns={columns}
            getRowId={(r) => r.lineId}
            selectionEnabled={false}
            resourceName={(plural) => t(plural ? 'erp.bank.account.entryPlural' : 'erp.bank.account.entrySingular')}
            data-testid="erp-bank-only-in-books-table"
        />
    );
}

/** The statements read into an account, newest first. */
export function StatementsTable({ rows, currency }: { rows: StatementRow[]; currency: string }) {
    const t = useTranslations('modules');
    const money = useMoney(currency);
    const columns = useMemo(
        () =>
            createColumns<StatementRow>([
                {
                    id: 'period',
                    header: t('erp.bank.account.colPeriod'),
                    accessorFn: (r) => r.periodTo,
                    cell: ({ row }) => <span className="whitespace-nowrap">{t('erp.bank.account.days', { from: formatDate(row.original.periodFrom), to: formatDate(row.original.periodTo) })}</span>,
                },
                { id: 'opening', header: t('erp.bank.account.colOpening'), accessorFn: (r) => r.opening, cell: ({ row }) => money(row.original.opening) },
                { id: 'credits', header: t('erp.bank.account.colIn'), accessorFn: (r) => r.credits, cell: ({ row }) => money(row.original.credits) },
                { id: 'debits', header: t('erp.bank.account.colOut'), accessorFn: (r) => r.debits, cell: ({ row }) => money(row.original.debits) },
                { id: 'closing', header: t('erp.bank.account.colClosing'), accessorFn: (r) => r.closing, cell: ({ row }) => money(row.original.closing) },
                { id: 'lines', header: t('erp.bank.account.colLines'), accessorFn: (r) => r.lineCount, cell: ({ row }) => <span className="tabular-nums">{row.original.lineCount}</span> },
                {
                    id: 'source',
                    header: t('erp.bank.account.colSource'),
                    accessorFn: (r) => r.source,
                    cell: ({ row }) => (
                        <span className="flex flex-col">
                            <span>{t(`erp.bank.account.source.${row.original.source}`)}</span>
                            <span className="text-xs text-content-muted">{formatDateTime(row.original.createdAt)}</span>
                        </span>
                    ),
                },
            ]),
        [t, money],
    );
    return (
        <DataTable
            data={rows}
            columns={columns}
            getRowId={(r) => r.id}
            selectionEnabled={false}
            resourceName={(plural) => t(plural ? 'erp.bank.account.statementPlural' : 'erp.bank.account.statementSingular')}
            data-testid="erp-bank-statements-table"
        />
    );
}

const LINE_VARIANT: Record<PreviewRow['state'], 'success' | 'neutral' | 'warning'> = { NEW: 'success', SAME: 'neutral', REVIEW: 'warning' };

/** The first lines of a file, as an import would read them. */
export function PreviewLinesTable({ rows, currency }: { rows: PreviewRow[]; currency: string }) {
    const t = useTranslations('modules');
    const money = useMoney(currency);
    const columns = useMemo(
        () =>
            createColumns<PreviewRow>([
                { id: 'day', header: t('erp.bank.account.colDay'), accessorFn: (r) => r.bookingDay, cell: ({ row }) => <span className="whitespace-nowrap">{formatDate(row.original.bookingDay)}</span> },
                {
                    id: 'who',
                    header: t('erp.bank.account.colWho'),
                    accessorFn: (r) => r.payer ?? '',
                    cell: ({ row }) => (
                        <span className="flex flex-col">
                            <span className="text-content-default">{row.original.payer ?? '—'}</span>
                            <span className="line-clamp-2 max-w-56 whitespace-normal break-words text-xs text-content-muted">{row.original.narrative ?? row.original.reference ?? ''}</span>
                        </span>
                    ),
                },
                { id: 'amount', header: t('erp.bank.account.colAmount'), accessorFn: (r) => r.amount, cell: ({ row }) => money(row.original.amount) },
                {
                    id: 'state',
                    header: t('erp.bank.account.colLineState'),
                    accessorFn: (r) => r.state,
                    cell: ({ row }) => (
                        <StatusBadge variant={LINE_VARIANT[row.original.state]} size="sm">
                            {t(`erp.bank.account.lineState.${row.original.state}`)}
                        </StatusBadge>
                    ),
                },
            ]),
        [t, money],
    );
    return (
        <DataTable
            data={rows}
            columns={columns}
            getRowId={(r) => String(r.lineNo)}
            selectionEnabled={false}
            resourceName={(plural) => t(plural ? 'erp.bank.account.linePlural' : 'erp.bank.account.lineSingular')}
            data-testid="erp-bank-preview-table"
        />
    );
}

/** How far a feed has read, newest first; one it may go back to offers it. */
export function CheckpointsTable({
    rows,
    currency,
    rollBack,
}: {
    rows: CheckpointRow[];
    currency: string;
    /** Absent when this person may not roll the feed back. */
    rollBack?: (checkpointId: string) => void;
}) {
    const t = useTranslations('modules');
    const money = useMoney(currency);
    const newest = rows.find((r) => r.rolledBackAt === null)?.id ?? null;
    const columns = useMemo(
        () =>
            createColumns<CheckpointRow>([
                { id: 'sequence', header: t('erp.bank.account.colNumber'), accessorFn: (r) => r.sequence, cell: ({ row }) => <span className="tabular-nums">{row.original.sequence}</span> },
                { id: 'through', header: t('erp.bank.account.colThrough'), accessorFn: (r) => r.throughDay, cell: ({ row }) => <span className="whitespace-nowrap">{formatDate(row.original.throughDay)}</span> },
                { id: 'closing', header: t('erp.bank.account.colClosing'), accessorFn: (r) => r.closing, cell: ({ row }) => money(row.original.closing) },
                {
                    id: 'state',
                    header: t('erp.bank.account.colState'),
                    accessorFn: (r) => String(r.verified),
                    cell: ({ row }) => {
                        const c = row.original;
                        const state = c.rolledBackAt ? 'ROLLED_BACK' : c.verified ? 'VERIFIED' : c.acceptedAt ? 'ACCEPTED' : 'GAP';
                        const variant = state === 'VERIFIED' ? 'success' : state === 'GAP' ? 'error' : state === 'ACCEPTED' ? 'warning' : 'neutral';
                        return (
                            <span className="flex flex-col items-start gap-tight">
                                <StatusBadge variant={variant} size="sm">
                                    {t(`erp.bank.account.checkpoint.${state}`)}
                                </StatusBadge>
                                {c.gap && <span className="text-xs text-content-muted">{money(c.gap)}</span>}
                            </span>
                        );
                    },
                },
                ...(rollBack
                    ? [
                          {
                              id: 'rollBack',
                              header: '',
                              cell: ({ row }: { row: { original: CheckpointRow } }) =>
                                  // Nothing was read after the newest one, so there is nothing to go back over.
                                  row.original.canRollBackTo && row.original.id !== newest ? (
                                      <Button variant="ghost" size="sm" onClick={() => rollBack(row.original.id)} id={`erp-bank-feed-roll-back-${row.original.sequence}`}>
                                          {t('erp.bank.account.rollBackHere')}
                                      </Button>
                                  ) : null,
                          },
                      ]
                    : []),
            ]),
        [t, money, newest, rollBack],
    );
    return (
        <DataTable
            data={rows}
            columns={columns}
            getRowId={(r) => r.id}
            selectionEnabled={false}
            resourceName={(plural) => t(plural ? 'erp.bank.account.checkpointPlural' : 'erp.bank.account.checkpointSingular')}
            data-testid="erp-bank-checkpoints-table"
        />
    );
}
