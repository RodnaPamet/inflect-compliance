'use client';

/**
 * THE MEMORY PAGE's index (agent memory, Step 9) — the agents that hold
 * memories, how many are live (recall returns them) and how many in all,
 * replaced and expired ones included. A row opens the agent's memories in a
 * side sheet (`?agent=<id>`), where they are read, and deleted by a holder of
 * `agent_memory.manage`. No editing (D-MEM-4).
 *
 * The rows come from the server through the usecase (counts only). After a
 * delete commits, the sheet asks the index again through
 * `GET …/admin/agents/memories`, so the counts follow.
 */
import { useCallback, useMemo, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';

import { Book2 } from '@inflect/ui/components/ui/icons/glyphs';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { EmptyState } from '@/components/ui/empty-state';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge, type StatusBadgeVariant } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { AgentsViewsMenu } from '../AgentsViewsMenu';
import { AgentMemorySheet } from './AgentMemorySheet';
import { buildMemoryFilters, MEMORY_FILTER_KEYS } from './filter-defs';
import {
    filterMemoryAgents,
    MEMORY_INDEX_PATH,
    type AgentWithMemoriesWire,
} from './memory-ui';

interface Props {
    tenantSlug: string;
    initialAgents: AgentWithMemoriesWire[];
    truncated: boolean;
    /** `agent_memory.manage`: offers the delete controls. */
    canManage: boolean;
    canReviewProposals: boolean;
    canCompose: boolean;
    canInvestigate: boolean;
    canSetOrphanPass?: boolean;
    oversightReads?: Readonly<{ decisions: boolean; receipts: boolean; quarantine: boolean }>;
}

const STATUS_VARIANT: Record<string, StatusBadgeVariant> = {
    DRAFT: 'neutral',
    ACTIVE: 'success',
    SUSPENDED: 'warning',
    RETIRED: 'neutral',
};

const STATUS_LABEL_KEY: Readonly<Record<string, 'memory.status.DRAFT' | 'memory.status.ACTIVE' | 'memory.status.SUSPENDED' | 'memory.status.RETIRED'>> = {
    DRAFT: 'memory.status.DRAFT',
    ACTIVE: 'memory.status.ACTIVE',
    SUSPENDED: 'memory.status.SUSPENDED',
    RETIRED: 'memory.status.RETIRED',
};

function useMemoryFilters() {
    const tMemory = useTranslations('agents');
    const tGroup = useTranslations('common.filterGroups');
    return useMemo(
        () =>
            buildMemoryFilters({
                status: tMemory('memory.filters.status'),
                statusDesc: tMemory('memory.filters.statusDesc'),
                group: tGroup('attributes'),
                statusValues: {
                    DRAFT: tMemory('memory.status.DRAFT'),
                    ACTIVE: tMemory('memory.status.ACTIVE'),
                    SUSPENDED: tMemory('memory.status.SUSPENDED'),
                    RETIRED: tMemory('memory.status.RETIRED'),
                },
            }),
        [tMemory, tGroup],
    );
}

export function MemoryClient(props: Props) {
    const filters = useMemoryFilters();
    const filterCtx = useFilterContext(filters, [...MEMORY_FILTER_KEYS]);
    return (
        <FilterProvider value={filterCtx}>
            <MemoryInner {...props} />
        </FilterProvider>
    );
}

function MemoryInner({
    tenantSlug,
    initialAgents,
    truncated,
    canManage,
    canReviewProposals,
    canCompose,
    canInvestigate,
    canSetOrphanPass = false,
    oversightReads,
}: Props) {
    const t = useTranslations('agents');
    const filterDefs = useMemoryFilters();
    const { state, search, hasActive } = useFilters();
    const apiUrl = useTenantApiUrl();
    const router = useRouter();
    const pathname = usePathname();
    const searchParams = useSearchParams();
    const [agents, setAgents] = useState(initialAgents);

    const rows = useMemo(
        () => filterMemoryAgents(agents, (state.status ?? []) as string[], search),
        [agents, state.status, search],
    );

    const openAgentId = searchParams.get('agent');
    const openAgent = openAgentId ? agents.find((a) => a.agentId === openAgentId) ?? null : null;

    const setOpen = useCallback(
        (agentId: string | null) => {
            const next = new URLSearchParams(searchParams.toString());
            if (agentId) next.set('agent', agentId);
            else next.delete('agent');
            const qs = next.toString();
            router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
        },
        [pathname, router, searchParams],
    );

    /** Read the index again after a delete commits, so the counts follow. */
    const reloadIndex = useCallback(async () => {
        try {
            const res = await fetch(apiUrl(MEMORY_INDEX_PATH));
            if (!res.ok) return;
            const body = (await res.json()) as { agents: AgentWithMemoriesWire[] };
            setAgents(body.agents);
        } catch {
            // The counts stay as they were; the sheet already says what happened.
        }
    }, [apiUrl]);

    const columns = useMemo(
        () =>
            createColumns<AgentWithMemoriesWire>([
                {
                    id: 'name',
                    header: t('memory.colAgent'),
                    accessorFn: (r) => r.name,
                    cell: ({ row }) => (
                        <span className="font-medium text-content-default" data-testid={`memory-agent-${row.original.agentId}`}>
                            {row.original.name}
                        </span>
                    ),
                },
                {
                    id: 'status',
                    header: t('memory.colStatus'),
                    accessorFn: (r) => r.status,
                    cell: ({ row }) => (
                        <StatusBadge variant={STATUS_VARIANT[row.original.status] ?? 'neutral'} size="sm">
                            {STATUS_LABEL_KEY[row.original.status] ? t(STATUS_LABEL_KEY[row.original.status]) : row.original.status}
                        </StatusBadge>
                    ),
                },
                {
                    id: 'live',
                    header: t('memory.colLive'),
                    accessorFn: (r) => r.live,
                    cell: ({ row }) => <span className="text-sm text-content-default">{row.original.live}</span>,
                },
                {
                    id: 'total',
                    header: t('memory.colTotal'),
                    accessorFn: (r) => r.total,
                    cell: ({ row }) => <span className="text-sm text-content-muted">{row.original.total}</span>,
                },
                {
                    id: 'last',
                    header: t('memory.colLastRemembered'),
                    accessorFn: (r) => r.lastRememberedAt ?? '',
                    cell: ({ row }) => (
                        <span className="text-sm text-content-muted">
                            {row.original.lastRememberedAt ? formatDateTime(row.original.lastRememberedAt) : '—'}
                        </span>
                    ),
                },
            ]),
        [t],
    );

    return (
        <EntityListPage<AgentWithMemoriesWire>
            header={{
                back: { smart: true },
                breadcrumbs: [
                    { label: t('crumbDashboard'), href: `/t/${tenantSlug}/dashboard` },
                    { label: t('register.breadcrumb'), href: `/t/${tenantSlug}/agents` },
                    { label: t('memory.breadcrumb') },
                ],
                title: (
                    <>
                        <Book2 className="inline-block mr-2 h-5 w-5 align-text-bottom" />
                        {t('memory.title')}
                    </>
                ),
                description: t('memory.description'),
            }}
            banner={
                truncated ? (
                    <InlineNotice variant="warning" icon={null} data-testid="memory-index-truncated">
                        {t('memory.indexTruncated')}
                    </InlineNotice>
                ) : undefined
            }
            filters={{
                defs: filterDefs,
                searchId: 'memory-search',
                searchPlaceholder: t('memory.searchPlaceholder'),
                toolbarActions: (
                    <AgentsViewsMenu
                        current="memory"
                        tenantSlug={tenantSlug}
                        canReviewProposals={canReviewProposals}
                        canCompose={canCompose}
                        canInvestigate={canInvestigate}
                        canReadMemories
                        canSetOrphanPass={canSetOrphanPass}
                        oversightReads={oversightReads}
                    />
                ),
            }}
            table={{
                'data-testid': 'memory-agents-table',
                data: rows,
                columns,
                getRowId: (r) => r.agentId,
                onRowClick: (row) => setOpen(row.original.agentId),
                selectionEnabled: false,
                resourceName: (plural) => (plural ? t('memory.resourcePlural') : t('memory.resourceSingular')),
                emptyState: (
                    <EmptyState
                        icon={Book2}
                        title={hasActive ? t('memory.emptyMatchingTitle') : t('memory.emptyTitle')}
                        description={hasActive ? t('memory.emptyMatchingDesc') : t('memory.emptyDesc')}
                    />
                ),
            }}
        >
            {openAgent && (
                <AgentMemorySheet
                    key={openAgent.agentId}
                    tenantSlug={tenantSlug}
                    agent={openAgent}
                    canManage={canManage}
                    onClose={() => setOpen(null)}
                    onChanged={reloadIndex}
                />
            )}
        </EntityListPage>
    );
}
