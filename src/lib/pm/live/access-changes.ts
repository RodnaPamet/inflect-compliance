/**
 * The PM module's access-change hook (Islestone module A25; Islestone's
 * `publishSessionRevocations` in `src/lib/collab/notices.ts`, sub-phase 4.1b,
 * same licensor; its owner decision 360): an `access` notice per person on
 * the workspace's channel, so their open change-notice streams end and their
 * open page editors are re-checked at once.
 *
 * A session is the person's, not a workspace's, so a revocation is announced
 * in every workspace they are an ACTIVE member of, at most 2,000 memberships;
 * the token refresh covers the rest. Server-only.
 */
import type { AccessChangeHook } from '@/lib/modules/access-changes';
import { prisma } from '@/lib/prisma';
import { getRedis } from '@/lib/redis';

import { publishAccessNotices } from './collector';
import { NOTICE_BATCH_MAX } from './publish';

export const pmAccessChangeHook: AccessChangeHook = {
    async accessChanged(tenantId, userIds) {
        await publishAccessNotices(tenantId, userIds);
        // 8.4d: an Owner who is one no more is named in private projects they no longer see.
        const { buildTenantSystemJobContext } = await import('@/app-layer/context-system');
        const { askCleanupAfterRoleChange } = await import('@/app-layer/usecases/pm/project-outsiders');
        await askCleanupAfterRoleChange(await buildTenantSystemJobContext({ tenantId, job: 'pm-access-cleanup' }), userIds);
    },
    async sessionsRevoked(userIds) {
        // Without Redis there is no channel, so nothing to read the workspaces for.
        if (!getRedis()) return;
        const memberships = await prisma.tenantMembership.findMany({
            where: { userId: { in: [...new Set(userIds)].slice(0, NOTICE_BATCH_MAX) }, status: 'ACTIVE' },
            select: { tenantId: true, userId: true },
            take: NOTICE_BATCH_MAX,
        });
        const byTenant = new Map<string, string[]>();
        for (const m of memberships) byTenant.set(m.tenantId, [...(byTenant.get(m.tenantId) ?? []), m.userId]);
        for (const [tenantId, people] of byTenant) await publishAccessNotices(tenantId, people);
    },
    // A38b: their linked Slack accounts end with their sessions (Islestone's decision 705).
    async signedOutEverywhere(userIds, onlyIn) {
        const { endChatLinks } = await import('@/app-layer/usecases/pm/chat-identity');
        await endChatLinks(userIds, onlyIn);
    },
    // 8.4e: the public links of a workspace that lost the module. Their addresses answer nothing already.
    async moduleLost(tenantIds) {
        const { endPublicLinksOfLostWorkspace } = await import('@/app-layer/usecases/pm/public-link-end');
        const holding = await prisma.publicLink.findMany({ where: { tenantId: { in: [...tenantIds] } }, distinct: ['tenantId'], select: { tenantId: true }, take: tenantIds.length });
        // guardrail-allow: n+1 — one short transaction for each workspace that had a public link, on an operator's or an organization admin's rare act.
        for (const { tenantId } of holding) await endPublicLinksOfLostWorkspace(tenantId);
    },
};
