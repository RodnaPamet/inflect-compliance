import { getTranslations } from 'next-intl/server';

import { getTenantCtx } from '@/app-layer/context';
import { oversightReadsFor } from '@/app-layer/usecases/agent-oversight-settings';
import { listPeerAgents } from '@/app-layer/usecases/peer-agents';
import { peerInvitationRefusal } from '@/lib/agentic/peer-invitation-rules';
import { getTenantA2aSigningKeys } from '@/app-layer/usecases/a2a-signing-key';
import { listAssignableUsers } from '@/app-layer/usecases/tenant-admin';
import { listVendors } from '@/app-layer/usecases/vendor';
import { listRegisteredAgents } from '@/app-layer/usecases/agent-registry';
import { listWorkflowDefinitions } from '@/lib/agentic/workflow-registry';
import { localizedWorkflowName } from '@/lib/agentic/workflow-labels';
import { ForbiddenPage } from '@/components/ForbiddenPage';
import { mayReadAgentActivity } from '@/lib/permissions';
import { viewerAgentMemoryAffordances } from '@/lib/agentic/viewer-agent-memory';

import { PeersClient, type PeerRow } from './PeersClient';
import type { SigningKeyView } from './SigningKeyPanel';

export const dynamic = 'force-dynamic';

/**
 * A2A PEERS (#3679) — Server Component.
 *
 * `/agents/peers`, reached from the agents "Views" menu. Gated on
 * `admin.agent_registry`, the key every peer route takes (owner decision
 * 2026-10-18, threat-model R3): which other organisation's agent the tenant
 * talks to is configuration. Refused here as well as in the usecases, so a
 * caller without the key gets the ForbiddenPage every agent surface shows and
 * no data fetch starts.
 *
 * The signing key is read through the same usecase the API uses, which selects
 * the public half only. Whether the reader may ROTATE it (`admin.tenant_lifecycle`,
 * OWNER) comes back with it, so the panel offers the button only to an owner.
 *
 * Invite and Accept are offered only where the invitation usecase would take
 * them (#5764): the same `peerInvitationRefusal` it throws on. The register key
 * opens this page, but an invitation also stores an outbound connection, which
 * needs the coarse admin tier an AI admin does not hold.
 */
export default async function PeersPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const resolved = await params;
    const ctx = await getTenantCtx(resolved);
    const tWorkflows = await getTranslations('agentWorkflows');

    if (!ctx.appPermissions?.admin?.agent_registry) {
        const t = await getTranslations('agents');
        return <ForbiddenPage title={t('register.accessTitle')} message={t('register.accessMessage')} />;
    }

    // The registration form's pickers (#3807). Best-effort, as on the agent
    // page: a reader who may register but not list suppliers gets an empty
    // picker and the usecase's refusal, rather than no page at all.
    // A failed member or vendor read is SAID, not swallowed into an empty
    // picker that cannot be filled (#4901). The vendor list is only the first
    // page; the form searches the vendor register for the rest.
    const [peers, keys, owners, vendors, oversightReads, agentsRead] = await Promise.all([
        listPeerAgents(ctx),
        getTenantA2aSigningKeys(ctx),
        listAssignableUsers(ctx).catch(() => null),
        listVendors(ctx, {}, { take: 50 }).catch(() => null),
        oversightReadsFor(ctx),
        // An invitation's receiving agent (#3752). Best-effort, as the pickers above.
        listRegisteredAgents(ctx, { take: 200 }).catch(() => []),
    ]);

    const rows: PeerRow[] = peers.map((p) => ({
        id: p.id,
        name: p.name,
        cardUrl: p.cardUrl,
        status: p.status,
        pinnedCardHash: p.pinnedCardHash,
        pinRevision: p.pinRevision,
        observedCardHash: p.observedCardHash,
        inboundMessagesPerHour: p.inboundMessagesPerHour,
        ownerName: p.owner ? p.owner.name || p.owner.email : null,
        vendorName: p.vendor?.name ?? null,
    }));
    const iso = (d: Date | null) => (d ? d.toISOString() : null);
    const toPublic = (k: NonNullable<typeof keys.current>) => ({
        id: k.id,
        publicKey: k.publicKey,
        publicKeyMlDsa: k.publicKeyMlDsa,
        fingerprint: k.fingerprint,
        createdAt: k.createdAt.toISOString(),
        retiredAt: iso(k.retiredAt),
    });
    const signingKey: SigningKeyView = {
        current: keys.current ? toPublic(keys.current) : null,
        retired: keys.retired.map(toPublic),
        canRotate: keys.canRotate,
    };

    return (
        <PeersClient
            tenantSlug={resolved.tenantSlug}
            initialRows={rows}
            signingKey={signingKey}
            canReviewProposals={mayReadAgentActivity(ctx.appPermissions?.admin)}
            canCompose={Boolean(ctx.appPermissions?.admin?.view)}
            canSetOrphanPass={Boolean(ctx.appPermissions?.admin?.tenant_lifecycle)}
            canReadMemories={(await viewerAgentMemoryAffordances(ctx, resolved.tenantSlug)).canRead}
            canInvitePeers={peerInvitationRefusal(ctx) === null}
            oversightReads={oversightReads}
            ownersUnavailable={owners === null}
            vendorsUnavailable={vendors === null}
            owners={(owners ?? []).map((m: { id: string; name: string | null; email: string }) => ({
                id: m.id,
                label: m.name ?? m.email,
            }))}
            vendors={(vendors ?? []).map((v: { id: string; name: string }) => ({ id: v.id, label: v.name }))}
            agents={agentsRead
                .filter((a) => a.status !== 'RETIRED')
                .map((a) => ({ id: a.id, label: a.name }))}
            // A peer's task carries text only, so a workflow that declares a
            // required input could never be started by one.
            workflows={listWorkflowDefinitions()
                .filter((w) => (w.requiredInput ?? []).length === 0)
                .map((w) => ({ id: w.key, label: localizedWorkflowName(w.key, w.name, tWorkflows) }))}
        />
    );
}
