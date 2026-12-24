'use client';

/**
 * The statements prepared for the year (Inflect Business P18.3), every
 * revision, newest first. A row opens its own page, where the figures, the
 * checks and every step are.
 */
import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/empty-state';
import { useFilters } from '@/components/ui/filter';
import { StatusBadge } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { BulletList } from '@inflect/ui/components/ui/icons/glyphs';
import { formatDate } from '@inflect/ui/lib/format-date';
import { STATEMENT_SET_VARIANT, statementSetHref, type StatementSetRow, statementStatusVariant, statementStatusKey } from '@/lib/erp/statements/statements-ui';
import { useGuardedPush } from '@/lib/nav/use-guarded-push';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { PrepareModal } from './PrepareModal';
import type { StatementViewProps } from './StatementsClient';
import { useStatementDialog } from './use-statement-dialog';

const NO_ROWS: StatementSetRow[] = [];

export function SetsView({ scope, sets, profiles, loading, filterDefs, strip, notice, refresh }: StatementViewProps) {
    const t = useTranslations('modules.erp.financialStatements');
    const { tenantSlug } = useTenantContext();
    const push = useGuardedPush();
    const { state, search } = useFilters();
    const { dialog, open, close, stale } = useStatementDialog<'prepare'>(refresh);
    const go = (setId: string) => scope && push(statementSetHref(tenantSlug, scope.bookId, setId));
    const basis = state.basis?.[0];
    const term = search.trim().toLowerCase();
    const items = sets?.items ?? NO_ROWS;
    const rows = useMemo(
        () =>
            items.filter(
                (r) =>
                    (!basis || r.statementBasis === basis) &&
                    (!term || `${r.revision} ${t(`basis.${r.statementBasis}`)} ${t(`setStatus.${statementStatusKey(STATEMENT_SET_VARIANT, r.setStatus)}`)}`.toLowerCase().includes(term)),
            ),
        [items, basis, term, t],
    );

    const columns = useMemo(
        () =>
            createColumns<StatementSetRow>([
                {
                    id: 'revision',
                    header: t('sets.colRevision'),
                    accessorFn: (r) => r.revision,
                    cell: ({ row }) => <span className="text-content-emphasis">{t('sets.revisionOf', { year: String(row.original.fiscalYear), revision: row.original.revision })}</span>,
                },
                { id: 'basis', header: t('sets.colBasis'), accessorFn: (r) => r.statementBasis, cell: ({ row }) => t(`basis.${row.original.statementBasis}`) },
                {
                    id: 'status',
                    header: t('sets.colStatus'),
                    accessorFn: (r) => r.setStatus,
                    cell: ({ row }) => (
                        <span className="flex flex-wrap items-center gap-tight">
                            <StatusBadge variant={statementStatusVariant(STATEMENT_SET_VARIANT, row.original.setStatus)}>{t(`setStatus.${statementStatusKey(STATEMENT_SET_VARIANT, row.original.setStatus)}`)}</StatusBadge>
                            {row.original.setStatus === 'DRAFT' && row.original.blockerCount > 0 && (
                                <span className="text-xs text-content-error">{t('sets.blockers', { count: row.original.blockerCount })}</span>
                            )}
                            {row.original.setStatus === 'APPROVED' && row.original.correctionRequiredAt && (
                                <span className="text-xs text-content-warning">{t('sets.toCorrect')}</span>
                            )}
                        </span>
                    ),
                },
                {
                    id: 'prepared',
                    header: t('sets.colPrepared'),
                    accessorFn: (r) => r.createdAt,
                    cell: ({ row }) => <span className="whitespace-nowrap text-content-muted">{formatDate(row.original.createdAt)}</span>,
                },
                {
                    id: 'approved',
                    header: t('sets.colApproved'),
                    accessorFn: (r) => r.approvedAt ?? '',
                    cell: ({ row }) => <span className="whitespace-nowrap text-content-muted">{row.original.approvedAt ? formatDate(row.original.approvedAt) : '—'}</span>,
                },
            ]),
        [t],
    );

    const empty = !scope
        ? { title: t('noPeriods'), description: t('noPeriodsDesc') }
        : basis || term
          ? { title: t('sets.emptyMatchingTitle'), description: t('emptyMatchingDesc') }
          : { title: t('sets.noSets', { year: scope.year }), description: t('sets.noSetsDesc') };

    return (
        <EntityListPage<StatementSetRow>
            header={{
                title: t('title'),
                description: t('description'),
                actions:
                    scope && sets?.can.prepare ? (
                        <Button variant="primary" icon={<Plus />} onClick={() => open('prepare')} id="erp-statements-new">
                            {t('sets.new')}
                        </Button>
                    ) : undefined,
            }}
            kpis={strip}
            banner={notice}
            filters={{ defs: filterDefs, searchId: 'erp-statements-search', searchPlaceholder: t('sets.searchPlaceholder') }}
            table={{
                data: rows,
                columns,
                loading: loading && !sets,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                onRowClick: (row) => go(row.original.id),
                'data-testid': 'erp-statements-table',
                resourceName: (plural) => (plural ? t('sets.resourcePlural') : t('sets.resource')),
                emptyState: <EmptyState icon={BulletList} title={empty.title} description={empty.description} />,
            }}
            tableFooter={sets?.nextCursor ? <p className="text-sm text-content-muted">{t('sets.newestOnly', { count: items.length })}</p> : undefined}
        >
            {dialog && scope && <PrepareModal scope={scope} profiles={profiles} onClose={close} onDone={(id) => { close(); refresh(); go(id); }} onStale={stale} />}
        </EntityListPage>
    );
}
