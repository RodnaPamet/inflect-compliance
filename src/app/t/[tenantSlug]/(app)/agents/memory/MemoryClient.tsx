'use client';

/**
 * THE MEMORY PAGE's index (agent memory, Step 9) — the agents that hold
 * memories, how many are live (recall returns them) and how many in all,
 * replaced and expired ones included. A row opens the agent's memories in a
 * side sheet (`?agent=<id>`), where they are read, and deleted by a holder of
 * `agent_memory.manage`. No editing (D-MEM-4). The same holder may give one
 * agent its starting facts (`StartingFactsDialog`, D-MEM-12).
 *
 * The rows come from the server through the usecase (counts only). After a
 * delete commits, the sheet asks the index again through
 * `GET …/admin/agents/memories`, so the counts follow.
 *
 * What a delete did is kept here rather than in the sheet: the DELETE is sent
 * when the Undo window closes, and the sheet may be closed or reopened by then.
 */
import { useCallback, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';

import { Book2 } from '@inflect/ui/components/ui/icons/glyphs';
import { Button } from '@/components/ui/button';
import { EntityListPage } from '@/components/layout/EntityListPage';
import { EmptyState } from '@/components/ui/empty-state';
import { FilterProvider, useFilterContext, useFilters } from '@/components/ui/filter';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge, type StatusBadgeVariant } from '@/components/ui/status-badge';
import { createColumns } from '@/components/ui/table';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import type { StartingFactsTarget } from '@/lib/agentic/memory/starting-facts';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { AgentsViewsMenu } from '../AgentsViewsMenu';
import { AgentMemorySheet } from './AgentMemorySheet';
import { StartingFactsDialog } from './StartingFactsDialog';
import { buildMemoryFilters, MEMORY_FILTER_KEYS } from './filter-defs';
import {
    filterMemoryAgents,
    MEMORY_INDEX_PATH,
    STATUS_LABEL_KEY,
    type AgentWithMemoriesWire,
} from './memory-ui';

interface Props {
    tenantSlug: string;
    initialAgents: AgentWithMemoriesWire[];
    truncated: boolean;
    /** The owner's switch for the workspace. Off, no agent recalls or keeps anything. */
    memoryEnabled: boolean;
    /** `agentMemoryAffordances`: offers the delete controls. */
    canManage: boolean;
    /** `agentMemoryAffordances`: offers the starting facts dialog. */
    canAdd?: boolean;
    /** The agents that can be given facts, read only when `canAdd`. */
    startingFactsTargets?: readonly StartingFactsTarget[];
    startingFactsTruncated?: boolean;
    canReviewProposals: boolean;
    canCompose: boolean;
    canInvestigate: boolean;
    canSetOrphanPass?: boolean;
    oversightReads?: Readonly<{ decisions: boolean; receipts: boolean; quarantine: boolean }>;
}

const NO_TARGETS: readonly StartingFactsTarget[] = [];

const STATUS_VARIANT: Record<string, StatusBadgeVariant> = {
    DRAFT: 'neutral',
    ACTIVE: 'success',
    SUSPENDED: 'warning',
    RETIRED: 'neutral',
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
    memoryEnabled,
    canManage,
    canAdd = false,
    startingFactsTargets = NO_TARGETS,
    startingFactsTruncated = false,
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
    /** Every agent listed since the page opened, by id: one whose last memory went leaves the index. */
    const [seen, setSeen] = useState<ReadonlyMap<string, AgentWithMemoriesWire>>(
        () => new Map(initialAgents.map((a) => [a.agentId, a])),
    );
    /** Memories deleted on screen. An id leaves only on Undo or when its delete fails. */
    const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
    /** The hidden ones whose delete the server has answered: they are gone, not only out of sight. */
    const [deleted, setDeleted] = useState<ReadonlySet<string>>(new Set());
    /** Per agent, why its last delete failed. */
    const [failures, setFailures] = useState<Readonly<Record<string, string>>>({});

    const [addingFacts, setAddingFacts] = useState(false);
    /** Raised when facts were added, so an open sheet reads again. */
    const [factsAdded, setFactsAdded] = useState(0);

    const rows = useMemo(
        () => filterMemoryAgents(agents, (state.status ?? []) as string[], search),
        [agents, state.status, search],
    );

    const openAgentId = searchParams.get('agent');
    const openAgent = useMemo(() => {
        if (!openAgentId) return null;
        const listed = agents.find((a) => a.agentId === openAgentId);
        if (listed) return listed;
        // Its last memory was deleted: the sheet stays, on its empty state.
        const left = seen.get(openAgentId);
        return left ? { ...left, live: 0, total: 0 } : null;
    }, [agents, openAgentId, seen]);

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

    /** The newest index read asked for; an older one's answer is dropped. */
    const newestIndexRead = useRef(0);
    /** Read the index again after a delete or an add commits, so the counts follow. */
    const reloadIndex = useCallback(async () => {
        const mine = ++newestIndexRead.current;
        try {
            const res = await fetch(apiUrl(MEMORY_INDEX_PATH));
            if (!res.ok) return;
            const body = (await res.json()) as { agents: AgentWithMemoriesWire[] };
            if (mine !== newestIndexRead.current) return;
            setAgents(body.agents);
            setSeen((prev) => new Map([...prev, ...body.agents.map((a) => [a.agentId, a] as const)]));
        } catch {
            // The counts stay as they were; the sheet already says what happened.
        }
    }, [apiUrl]);

    const hide = useCallback((memoryId: string) => setHidden((prev) => new Set(prev).add(memoryId)), []);
    const unhide = useCallback(
        (memoryId: string) =>
            setHidden((prev) => {
                const next = new Set(prev);
                next.delete(memoryId);
                return next;
            }),
        [],
    );
    const setFailure = useCallback(
        (agentId: string, message: string | null) =>
            setFailures((prev) => {
                const next = { ...prev };
                if (message === null) delete next[agentId];
                else next[agentId] = message;
                return next;
            }),
        [],
    );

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
                actions: canAdd ? (
                    <Button
                        type="button"
                        id="starting-facts-btn"
                        variant="primary"
                        icon={<Plus />}
                        onClick={() => setAddingFacts(true)}
                    >
                        {t('memory.startingFacts.open')}
                    </Button>
                ) : undefined,
            }}
            banner={
                !memoryEnabled || truncated ? (
                    <div className="space-y-default">
                        {!memoryEnabled && (
                            <InlineNotice variant="info" icon={null} data-testid="memory-workspace-off">
                                {t('memory.workspaceOff')}
                            </InlineNotice>
                        )}
                        {truncated && (
                            <InlineNotice variant="warning" icon={null} data-testid="memory-index-truncated">
                                {t('memory.indexTruncated')}
                            </InlineNotice>
                        )}
                    </div>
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
                        description={hasActive ? t('memory.emptyMatchingDesc') : t(canAdd ? 'memory.emptyDescCanAdd' : 'memory.emptyDesc')}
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
                    hidden={hidden}
                    onHide={hide}
                    onUnhide={unhide}
                    deleted={deleted}
                    onDeleted={(memoryId) => setDeleted((prev) => new Set(prev).add(memoryId))}
                    failure={failures[openAgent.agentId] ?? null}
                    onFailure={setFailure}
                    onClose={() => setOpen(null)}
                    onChanged={reloadIndex}
                    onAddFacts={
                        canAdd && memoryEnabled && startingFactsTargets.some((a) => a.agentId === openAgent.agentId)
                            ? () => setAddingFacts(true)
                            : null
                    }
                    readAgain={factsAdded}
                />
            )}
            {canAdd && addingFacts && (
                <StartingFactsDialog
                    memoryEnabled={memoryEnabled}
                    targets={startingFactsTargets}
                    truncated={startingFactsTruncated}
                    initialAgentId={openAgentId}
                    onClose={() => setAddingFacts(false)}
                    onAdded={() => {
                        setAddingFacts(false);
                        setFactsAdded((n) => n + 1);
                        void reloadIndex();
                    }}
                />
            )}
        </EntityListPage>
    );
}
