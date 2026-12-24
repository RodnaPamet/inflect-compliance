'use client';

/**
 * The Automations page's Execution log tab (Islestone module A35e; Islestone's
 * `ExecutionLogView.tsx`, sub-phase 5.1b, same licensor): every execution, newest
 * first, with its rule, trigger, status, depth and reason, filtered by status and
 * rule on the server, a page at a time, and read again while it is shown. A row
 * opens the execution's sheet (`?execution=<id>`). Its filters have names of
 * their own in the address, so what the Rules tab was filtered or opened by is
 * never read as one of them.
 */
import { CircleDot, Workflow } from 'lucide-react';
import { useTranslations } from 'next-intl';
import dynamic from 'next/dynamic';
import { useMemo } from 'react';

import { EntityListPage } from '@/components/layout/EntityListPage';
import type { PageHeaderBack } from '@/components/layout/PageHeader';
import { Button } from '@/components/ui/button';
import { createFilterDefs, FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { createColumns } from '@/components/ui/table';
import { TableTitleButton } from '@/components/ui/table-title-cell';
import { AUTOMATION_EXECUTION_STATUSES, type AutomationExecutionData, type AutomationPageAffordances } from '@/lib/pm/automation/types';
import { formatDateTime } from '@inflect/ui/lib/format-date';

import { AutomationsTabs, ExecutionStatusBadge, useOpenInAddress, useReasonWords } from './automation-parts';
import { triggerWords } from './rule-words';
import { useAutomationRules, useExecutionLog, type ExecutionFilters } from './use-automations';

const ExecutionSheet = dynamic(() => import('./ExecutionSheet').then((m) => m.ExecutionSheet), { ssr: false });

function useExecutionFilterDefs() {
    const tDefs = useTranslations('modules.pm.automations');
    const { data } = useAutomationRules();
    return useMemo(
        () =>
            createFilterDefs({
                ended: { label: tDefs('filters.status'), icon: CircleDot, singleSelect: true, options: AUTOMATION_EXECUTION_STATUSES.map((s) => ({ value: s, label: tDefs(`executionStatus.${s}`) })) },
                ofRule: { label: tDefs('filters.rule'), icon: Workflow, singleSelect: true, options: (data?.rules ?? []).map((r) => ({ value: r.id, label: r.name })) },
            }),
        [tDefs, data],
    );
}

export interface ExecutionLogViewProps {
    affordances: AutomationPageAffordances;
    serverFilters?: Record<string, string>;
    back?: PageHeaderBack;
}

export function ExecutionLogView({ serverFilters, ...props }: ExecutionLogViewProps) {
    const defs = useExecutionFilterDefs();
    const filterCtx = useFilterContext(defs.filters, defs.filterKeys, { serverFilters });
    return (
        <FilterProvider value={filterCtx}>
            <ExecutionLog {...props} filterDefs={defs.filters} />
        </FilterProvider>
    );
}

function ExecutionLog({ affordances, back, filterDefs }: Omit<ExecutionLogViewProps, 'serverFilters'> & { filterDefs: ReturnType<typeof createFilterDefs>['filters'] }) {
    const t = useTranslations('modules.pm.automations');
    const reasonWords = useReasonWords();
    const { state } = useFilters();
    const filters = useMemo<ExecutionFilters>(() => ({ status: AUTOMATION_EXECUTION_STATUSES.find((s) => s === state.ended?.[0]), ruleId: state.ofRule?.[0] }), [state.ended, state.ofRule]);
    const log = useExecutionLog(filters);
    const [openId, open] = useOpenInAddress('execution');

    const columns = useMemo(
        () =>
            createColumns<AutomationExecutionData>([
                {
                    id: 'when',
                    header: t('col.when'),
                    cell: ({ row }) => (
                        <TableTitleButton onClick={() => open(row.original.id)}>
                            {formatDateTime(row.original.createdAt)}
                        </TableTitleButton>
                    ),
                },
                { id: 'rule', header: t('col.rule'), cell: ({ row }) => row.original.ruleName },
                { id: 'trigger', header: t('col.trigger'), cell: ({ row }) => triggerWords(t, row.original.triggerEvent) },
                { id: 'status', header: t('col.status'), cell: ({ row }) => <ExecutionStatusBadge status={row.original.status} /> },
                { id: 'depth', header: t('col.depth'), cell: ({ row }) => row.original.depth },
                { id: 'reason', header: t('col.reason'), cell: ({ row }) => (row.original.failureReason ? reasonWords(row.original.failureReason) : '—') },
            ]),
        [t, open, reasonWords],
    );

    return (
        <EntityListPage<AutomationExecutionData>
            header={{ title: t('log.title'), description: t('log.description'), back }}
            kpis={<AutomationsTabs />}
            filters={{ defs: filterDefs, searchId: 'pm-automation-executions-search' }}
            table={{
                data: log.items,
                columns,
                loading: log.isLoading,
                error: log.error ? t('loadFailed') : undefined,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                emptyState: filters.status || filters.ruleId ? t('log.emptyFiltered') : t('log.empty'),
                resourceName: (plural: boolean) => (plural ? t('log.resourcePlural') : t('log.resource')),
                'data-testid': 'pm-automation-executions-table',
            }}
            tableFooter={log.hasMore ? <Button variant="secondary" text={t('loadMore')} onClick={log.loadMore} /> : undefined}
        >
            {openId && <ExecutionSheet key={openId} executionId={openId} manage={affordances.manage} onClose={() => open(null)} onOpen={open} />}
        </EntityListPage>
    );
}
