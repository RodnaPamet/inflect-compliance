/**
 * What a guest's invitation opens, asked when it is used (Islestone module 8.4g): the
 * hook of Platform's redemption (`src/lib/modules/guest-invites.ts`).
 *
 * AN INVITATION IS A PROMISE MADE EARLIER, so nothing it says is taken as it was
 * written. Each project of it opens only while:
 *   - the deployment, the workspace's right to the module and the workspace's own switch
 *     let guests in, and the level is one the workspace still gives;
 *   - the project is there. An archived one opens, to be read; a deleted one does not;
 *   - whoever offered it could offer it now: an active member who may invite guests and
 *     sees the project. An Admin who left, became a Viewer or lost a private project
 *     takes the invitations they sent with them.
 * Whose firm they were said to be from is what they are from once they are in (8.4h): the
 * last one named, unless it was retired meanwhile, which keeps nobody out.
 * One project that does not open leaves the others. The people's page asks the same
 * ({@link offersThatOpen}), so it says which of the waiting invitations are worth nothing.
 */
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { letsGuestsIn } from '@/app-layer/policies/pm/guests';
import { seesProject } from '@/app-layer/policies/pm/project-visibility';
import { FirmRepository } from '@/app-layer/repositories/pm/FirmRepository';
import { GuestRepository, type GuestSettingsRow, type OfferedPlace } from '@/app-layer/repositories/pm/GuestRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { ProjectAccessRepository } from '@/app-layer/repositories/pm/ProjectAccessRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import type { GuestInvitation, GuestInviteHook } from '@/lib/modules/guest-invites';
import { runInPmReadContext, runPmPartOfTransaction } from '@/lib/pm/db-context';
import { isPmGuestsOpen } from '@/lib/pm/guests/switch';
import { readHeldModulesById } from '@/lib/server/module-grants.server';

import { setFirmOfPersonInTx } from './firms';

/** Of these offers, those that open their project now, each with the project's name. `settings` are the workspace's, read in the same transaction. */
export async function offersThatOpen<T extends OfferedPlace>(db: PrismaTx, ctx: RequestContext, settings: GuestSettingsRow | null, offers: readonly T[]): Promise<Array<T & { projectName: string }>> {
    if (offers.length === 0 || !isPmGuestsOpen() || !settings?.guestsOn) return [];
    // Everybody's sight, not the caller's: the question is about whoever offered.
    const live = new Map((await ProjectRepository.visibleByIds(db, ctx, { kind: 'ALL' }, [...new Set(offers.map((o) => o.projectId))])).map((p) => [p.id, p.name]));
    const inviters = await PmMemberRepository.activeSight(db, ctx, offers.map((o) => o.addedById), letsGuestsIn);
    return offers.flatMap((o) => {
        const projectName = live.get(o.projectId);
        return projectName !== undefined && settings.levels.includes(o.level) && seesProject(inviters.get(o.addedById), o.projectId) ? [{ ...o, projectName }] : [];
    });
}

/** The workspace's own context, which acts for nobody; null where it does not hold the module in full. */
async function workspaceContext(tenantId: string): Promise<RequestContext | null> {
    if (!(await readHeldModulesById(tenantId)).includes('PM')) return null;
    return buildTenantSystemJobContext({ tenantId, job: 'pm-guest-invitation' });
}

async function opensIn(db: PrismaTx, ctx: RequestContext, invite: GuestInvitation) {
    return offersThatOpen(db, ctx, await GuestRepository.settings(db, ctx), await GuestRepository.offeredBy(db, ctx, invite.id));
}

export const pmGuestInviteHook: GuestInviteHook = {
    async opens(invite) {
        const ctx = await workspaceContext(invite.tenantId);
        if (!ctx) return [];
        return (await runInPmReadContext(ctx, (db) => opensIn(db, ctx, invite))).map((o) => o.projectName);
    },

    hold: (db, tenantId) => ProjectAccessRepository.holdGuests(db, tenantId),

    async settle(db, invite, userId) {
        const ctx = await workspaceContext(invite.tenantId);
        const projectIds: string[] = [];
        if (!ctx) return { projectIds, afterCommit: async () => undefined };
        const afterCommit = await runPmPartOfTransaction(db, ctx, async () => {
            const before = new Set(await ProjectAccessRepository.placesOf(db, ctx, userId));
            const opened = await opensIn(db, ctx, invite);
            for (const { projectId, level, addedById } of opened) {
                // guardrail-allow: n+1 — the few projects of one invitation, at the one moment it is accepted.
                if (!before.has(projectId)) await ProjectAccessRepository.putGuestIn(db, ctx, projectId, { userId, level, addedById });
                projectIds.push(projectId);
            }
            const named = opened.filter((o) => o.firmId !== null).at(-1);
            if (named?.firmId && (await FirmRepository.holdOffered(db, ctx, named.firmId))) await setFirmOfPersonInTx(db, ctx, { userId, firmId: named.firmId, addedById: named.addedById });
            // It is spent: what it offered is their places now, or nothing.
            await GuestRepository.withdraw(db, ctx, invite.id);
        });
        return { projectIds, afterCommit };
    },

    async places(tenantId, userIds) {
        const ctx = await workspaceContext(tenantId);
        return ctx ? runInPmReadContext(ctx, (db) => ProjectAccessRepository.countPlaces(db, ctx, userIds)) : new Map<string, number>();
    },

    async firms(tenantId, userIds) {
        const ctx = await workspaceContext(tenantId);
        return ctx ? runInPmReadContext(ctx, (db) => FirmRepository.firmNamesOfPeople(db, ctx, userIds)) : new Map<string, string>();
    },
};
