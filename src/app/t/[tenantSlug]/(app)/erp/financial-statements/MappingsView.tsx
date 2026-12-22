'use client';

/**
 * Which line of the statements each account belongs to (Inflect Business
 * P18.3). The line itself is a property of the account in the chart; here a
 * person may say where its movement goes in the cash flow, and which column
 * of the equity statement a capital account belongs to.
 */
import { useMemo } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { EmptyState } from '@/components/ui/empty-state';
import { useFilters } from '@/components/ui/filter';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { BulletList } from '@inflect/ui/components/ui/icons/glyphs';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import {
    MAPPING_VARIANT,
    statementCataloguePath,
    statementLabel,
    type CatalogueWire,
    type MappingRow,
} from '@/lib/erp/statements/statements-ui';
import { MappingModal, mappingTakes } from './MappingModal';
import type { StatementViewProps } from './StatementsClient';
import { useStatementDialog } from './use-statement-dialog';

const NO_ROWS: MappingRow[] = [];

export function MappingsView({ scope, mappings, loading, filterDefs, strip, notice, refresh }: StatementViewProps) {
    const t = useTranslations('modules.erp.financialStatements');
    const locale = useLocale();
    const { search } = useFilters();
    const { dialog, open, close, done, stale } = useStatementDialog<MappingRow>(refresh);
    const { data: catalogue } = useTenantSWR<CatalogueWire>(scope ? statementCataloguePath(scope.bookId) : null);
    const labelOf = useMemo(() => new Map((catalogue?.lines ?? []).map((l) => [l.code, statementLabel(l.label, locale)])), [catalogue, locale]);
    const term = search.trim().toLowerCase();
    const items = mappings?.items ?? NO_ROWS;
    const rows = useMemo(
        () => items.filter((r) => !term || `${r.accountCode} ${r.label} ${labelOf.get(r.statementLine ?? '') ?? ''}`.toLowerCase().includes(term)),
        [items, term, labelOf],
    );
    const canChange = (r: MappingRow) => Boolean(mappings?.can.manage) && catalogue !== undefined && (mappingTakes(r).cash || mappingTakes(r).equity);

    const columns = useMemo(() => {
        const line = (code: string | null) => (code ? (labelOf.get(code) ?? '…') : '—');
        return createColumns<MappingRow>([
            {
                id: 'account',
                header: t('mappings.colAccount'),
                accessorFn: (r) => r.accountCode,
                cell: ({ row }) => (
                    <span className="text-content-emphasis">
                        <span className="font-mono">{row.original.accountCode}</span> {row.original.label}
                    </span>
                ),
            },
            {
                id: 'line',
                header: t('mappings.colLine'),
                accessorFn: (r) => r.statementLine ?? '',
                cell: ({ row }) => {
                    const { placement, statementLine, unmappedWhy } = row.original;
                    if (placement === 'LINE') return line(statementLine);
                    return (
                        <span className="flex flex-wrap items-center gap-tight">
                            <StatusBadge variant={MAPPING_VARIANT[placement]}>{t(`placement.${placement}`)}</StatusBadge>
                            {unmappedWhy && <span className="text-xs text-content-muted">{t(`unmappedWhy.${unmappedWhy}`)}</span>}
                        </span>
                    );
                },
            },
            {
                id: 'cash',
                header: t('mappings.colCash'),
                accessorFn: (r) => r.cashFlowLine ?? '',
                cell: ({ row }) => (
                    <span className="text-content-default">
                        {line(row.original.cashFlowLine)}
                        {row.original.cashFlowLine && !row.original.cashFlowSet && <span className="text-content-muted"> {t('mappings.usual')}</span>}
                    </span>
                ),
            },
            {
                id: 'equity',
                header: t('mappings.colEquity'),
                accessorFn: (r) => r.equityColumn ?? '',
                cell: ({ row }) => (
                    <span className="text-content-default">
                        {line(row.original.equityColumn)}
                        {row.original.equityColumn && !row.original.equitySet && <span className="text-content-muted"> {t('mappings.usual')}</span>}
                    </span>
                ),
            },
        ]);
    }, [t, labelOf]);

    return (
        <EntityListPage<MappingRow>
            header={{ title: t('title'), description: t('mappings.description') }}
            kpis={strip}
            banner={notice}
            filters={{ defs: filterDefs, searchId: 'erp-statements-mappings-search', searchPlaceholder: t('mappings.searchPlaceholder') }}
            table={{
                data: rows,
                columns,
                loading: loading && !mappings,
                getRowId: (r) => r.accountId,
                selectionEnabled: false,
                onRowClick: (row) => canChange(row.original) && open(row.original),
                'data-testid': 'erp-statements-mappings-table',
                resourceName: (plural) => (plural ? t('mappings.resourcePlural') : t('mappings.resource')),
                emptyState: (
                    <EmptyState
                        icon={BulletList}
                        title={term ? t('mappings.emptyMatchingTitle') : scope ? t('mappings.noAccounts') : t('noPeriods')}
                        description={term ? t('emptyMatchingDesc') : scope ? t('mappings.noAccountsDesc') : t('noPeriodsDesc')}
                    />
                ),
            }}
            tableFooter={mappings?.truncated ? <p className="text-sm text-content-muted">{t('mappings.truncated', { count: items.length })}</p> : undefined}
        >
            {dialog && scope && catalogue && <MappingModal bookId={scope.bookId} row={dialog} catalogue={catalogue} onClose={close} onDone={done} onStale={stale} />}
        </EntityListPage>
    );
}
