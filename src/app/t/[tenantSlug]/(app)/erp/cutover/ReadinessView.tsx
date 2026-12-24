'use client';

/**
 * What ERP's own records prove about a book before anybody relies on it, and
 * what they cannot (Inflect Business P27). Nothing here says that ERP is
 * released: capacity, the bank, НАП, the accountant and the signatures are
 * decided by people outside the product, on every reading.
 */
import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { BulletList } from '@inflect/ui/components/ui/icons/glyphs';
import { READINESS_VARIANT, readinessRows, releaseGatePath, type ReadinessRow, type ReleaseGateWire } from '@/lib/erp/cutover/cutover-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import type { CutoverViewProps } from './CutoverClient';

export function ReadinessView({ bookId, filterDefs, switcher }: CutoverViewProps) {
    const t = useTranslations('modules');
    const read = useTenantSWR<ReleaseGateWire>(bookId ? releaseGatePath(bookId) : null);
    const rows = useMemo(() => (read.data ? readinessRows(read.data) : []), [read.data]);
    const missing = rows.filter((r) => r.state === 'MISSING').length;
    const outside = rows.filter((r) => r.state === 'OUTSIDE').length;

    const columns = useMemo(
        () =>
            createColumns<ReadinessRow>([
                {
                    id: 'line',
                    header: t('erp.cutover.readiness.colLine'),
                    accessorFn: (r) => r.code,
                    cell: ({ row }) => (
                        <span className="block min-w-0 space-y-tight whitespace-normal">
                            <span className="block font-medium text-content-emphasis">{t(row.original.outside ? `erp.cutover.outside.${row.original.code}` : `erp.cutover.gate.${row.original.code}`)}</span>
                            <span className="block text-xs text-content-muted">{t(row.original.outside ? `erp.cutover.outsideHint.${row.original.code}` : `erp.cutover.gateHint.${row.original.code}`)}</span>
                        </span>
                    ),
                },
                { id: 'state', header: t('erp.cutover.readiness.colState'), accessorFn: (r) => r.state, cell: ({ row }) => <StatusBadge variant={READINESS_VARIANT[row.original.state]}>{t(`erp.cutover.readinessState.${row.original.state}`)}</StatusBadge> },
            ]),
        [t],
    );

    return (
        <EntityListPage<ReadinessRow>
            header={{ title: t('erp.cutover.title'), description: t('erp.cutover.readiness.description') }}
            kpis={switcher}
            banner={
                read.error ? (
                    <InlineNotice variant="error" id="erp-cutover-readiness-failed">{t('erp.cutover.loadFailed')}</InlineNotice>
                ) : read.data ? (
                    <InlineNotice variant={missing > 0 ? 'warning' : 'info'} id="erp-cutover-readiness-sum">
                        {missing > 0 ? t('erp.cutover.readiness.missing', { count: missing }) : t('erp.cutover.readiness.factsMet')} {t('erp.cutover.readiness.outside', { count: outside })}
                    </InlineNotice>
                ) : undefined
            }
            filters={{ defs: filterDefs }}
            table={{
                data: rows,
                columns,
                loading: read.isLoading && !read.data,
                getRowId: (r) => r.code,
                selectionEnabled: false,
                'data-testid': 'erp-cutover-readiness-table',
                resourceName: (plural) => (plural ? t('erp.cutover.readiness.resourcePlural') : t('erp.cutover.readiness.resourceSingular')),
                emptyState: <EmptyState icon={BulletList} title={t('erp.cutover.readiness.nothing')} description={t('erp.cutover.readiness.nothingDesc')} />,
            }}
        />
    );
}
