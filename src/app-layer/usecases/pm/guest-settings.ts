/**
 * Whether a workspace has guests, and which levels its projects may give (Islestone
 * module 8.4g). Off until an Owner of the module turns it on.
 *
 * TURNED OFF, NOBODY IS REMOVED. A guest sees no project from the next request on, their
 * open pages are told, and no invitation can be accepted: `ProjectAccessRepository.guestsIn`
 * asks the switch in the same read that asks who is in a project. Turned on again, each is
 * where they were. So it is the one act that closes the door on everybody at once and can
 * be taken back; ending a guest's access is an act on that guest.
 *
 * A LEVEL TAKEN BACK stays with whoever has it, and is given to nobody new: a waiting
 * invitation at it no longer opens its project, which the project's page says.
 */
import { logEvent } from '@/app-layer/events/audit';
import { assertCanChangeGuestSettings, assertCanReadGuestSettings, mayChangeGuestSettings } from '@/app-layer/policies/pm/guests';
import { GuestRepository, type GuestSettingsRow } from '@/app-layer/repositories/pm/GuestRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { ProjectAccessRepository } from '@/app-layer/repositories/pm/ProjectAccessRepository';
import type { RequestContext } from '@/app-layer/types';
import { countGuestsHere, readGuestTerms, type GuestTerms } from '@/app-layer/usecases/module-guests';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError, notFound } from '@/lib/errors/types';
import { PM_GUEST_LEVELS, type PmGuestLevel } from '@/lib/modules/pm/contract/guest-routes';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { guestAllowance, knownGuestLevels } from '@/lib/pm/guests/config';
import { isPmGuestsOpen } from '@/lib/pm/guests/switch';
import type { GuestSettingsData } from '@/lib/pm/guests/types';

import { syncCalendars } from './calendar-sync-enqueue';
import { tellSightChanged } from './project-outsiders';

function assertOffered(): void {
    if (!isPmGuestsOpen()) throw notFound('Guests are not available.');
}

async function shown(db: PrismaTx, ctx: RequestContext, settings: GuestSettingsRow | null, terms: GuestTerms): Promise<GuestSettingsData> {
    return {
        guestsOn: settings?.guestsOn === true,
        // Before an Owner has said anything, all of them are offered to be said yes to.
        levels: settings?.levels ?? [...PM_GUEST_LEVELS],
        version: settings?.version ?? 0,
        mayChange: mayChangeGuestSettings(ctx),
        used: terms.elsewhere + (await countGuestsHere(db, ctx, new Date())),
        max: guestAllowance(terms.seats),
    };
}

/** Whether the workspace has guests, the levels, and how many there are of how many there may be. */
export async function getGuestSettings(ctx: RequestContext): Promise<GuestSettingsData> {
    assertOffered();
    await assertCanReadGuestSettings(ctx);
    const terms = await readGuestTerms(ctx);
    return runInPmReadContext(ctx, async (db) => shown(db, ctx, await GuestRepository.settings(db, ctx), terms));
}

/** Turn guests on for the workspace or off, and say which levels a project may give. */
export async function saveGuestSettings(ctx: RequestContext, input: { guestsOn: boolean; levels: readonly PmGuestLevel[] }, expectedVersion?: number): Promise<GuestSettingsData> {
    assertOffered();
    await assertCanChangeGuestSettings(ctx);
    const terms = await readGuestTerms(ctx);
    const after = { guestsOn: input.guestsOn, levels: knownGuestLevels(input.levels) };
    return runInPmContext(ctx, async (db) => {
        // Whoever lets a guest in at this moment goes first, or finds the switch as this leaves it.
        await ProjectAccessRepository.holdGuests(db, ctx.tenantId);
        const row = await GuestRepository.settings(db, ctx);
        const before = { guestsOn: row?.guestsOn === true, levels: row?.levels ?? [] };
        const version = expectedVersion ?? row?.version ?? 0;
        if (version !== (row?.version ?? 0)) throw changed(await shown(db, ctx, row, terms));
        const changedFields = [...(before.guestsOn === after.guestsOn ? [] : ['guestsOn']), ...(before.levels.join() === after.levels.join() ? [] : ['levels'])];
        if (changedFields.length === 0) return shown(db, ctx, row, terms);
        if ((await GuestRepository.saveSettings(db, ctx, version, after)) !== 1) throw changed(await shown(db, ctx, await GuestRepository.settings(db, ctx), terms));
        if (before.guestsOn !== after.guestsOn) {
            const guests = (await PmMemberRepository.guests(db, ctx)).map((g) => g.userId);
            tellSightChanged(db, ctx, guests);
            syncCalendars(db, ctx, { userIds: guests });
        }
        await logEvent(db, ctx, {
            action: 'GUEST_SETTINGS_CHANGED',
            entityType: 'TenantGuestSettings',
            entityId: ctx.tenantId,
            details: after.guestsOn ? (before.guestsOn ? 'Changed what guests of projects may be given' : 'Guests of projects turned on') : before.guestsOn ? 'Guests of projects turned off' : 'Changed what guests of projects may be given',
            detailsJson: { category: 'entity_lifecycle', entityName: 'TenantGuestSettings', operation: row ? 'updated' : 'created', changedFields, before, after },
        });
        return shown(db, ctx, await GuestRepository.settings(db, ctx), terms);
    });
}

const changed = (current: GuestSettingsData) => new ConflictError('This changed since you read it.', { reason: 'VERSION_CONFLICT', current });
