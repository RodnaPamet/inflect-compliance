'use client';

/** A proposal's place in the review queue, for a reader who may open that; `null` for everybody else. */
import { mayReadAgentActivity } from '@/lib/permissions';
import { usePermissions, useTenantHref } from '@/lib/tenant-context-provider';

export function useProposalQueueHref(): (proposalId: string) => string | null {
    const tenantHref = useTenantHref();
    const may = mayReadAgentActivity(usePermissions().admin);
    return (proposalId) => (may ? tenantHref(`/agents/proposals?proposal=${encodeURIComponent(proposalId)}`) : null);
}
