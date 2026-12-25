'use client';

/** A proposal's place in the review queue, for a reader who may open that; `null` for everybody else. */
import { mayReadAgentActivity } from '@/lib/agent-inventory-read';
import { usePermissions, useTenantHref } from '@/lib/tenant-context-provider';

/** Whether this reader may open the review queue at all: its page asks the same. */
export function useMayOpenProposalQueue(): boolean {
    return mayReadAgentActivity(usePermissions().admin);
}

export function useProposalQueueHref(): (proposalId: string) => string | null {
    const tenantHref = useTenantHref();
    const may = useMayOpenProposalQueue();
    return (proposalId) => (may ? tenantHref(`/agents/proposals?proposal=${encodeURIComponent(proposalId)}`) : null);
}
