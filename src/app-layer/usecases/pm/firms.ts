/**
 * The firms people of a workspace come from (Islestone module 8.4h; Islestone's roadmap
 * 8.4, same licensor): made, renamed, retired, and who is from which.
 *
 * ONE RECORD FOR THE WORKSPACE, used by all its projects, so that the same company is not
 * written five ways. Its name is a customer's text, stored encrypted; two of one name are
 * refused by a hash, whatever their case and spaces. A retired firm keeps its name.
 *
 * RETIRED, NEVER DELETED. An item that waits on it goes on saying so, and so does what the
 * figures counted; it is offered to nobody new. Whoever is from it stays from it.
 *
 * A PERSON IS FROM ONE FIRM, or none. It gives them nothing and takes nothing away: it is
 * what stands beside their name. It goes with their membership.
 *
 * THE AUDIT LOG names a firm by its id and never by its name, which is encrypted where it
 * is kept.
 */
import { logEvent } from '@/app-layer/events/audit';
import { assertCanManageFirms, assertCanReadFirms, mayManageFirms } from '@/app-layer/policies/pm/firms';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { FirmRepository } from '@/app-layer/repositories/pm/FirmRepository';
import { PmMemberRepository, type NamedMember } from '@/app-layer/repositories/pm/PmMemberRepository';
import { ProjectAccessRepository } from '@/app-layer/repositories/pm/ProjectAccessRepository';
import { isPersonContext } from '@/app-layer/request-context-kind';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { FIRM_NAME_MAX, FIRMS_PER_WORKSPACE, type FirmChoice, type FirmPerson, type FirmsData } from '@/lib/pm/firms/firm';
import { comparedFirmName, tidyFirmName } from '@/lib/pm/firms/name-hash';
import { sanitizePlainText } from '@/lib/security/sanitize';

import { refuseForSeat } from './person-refusal';

const noFirm = () => notFound('Firm not found');

function cleanName(raw: string): string {
    const name = tidyFirmName(sanitizePlainText(raw));
    if (!comparedFirmName(name)) throw badRequest('A firm needs a name.');
    if (name.length > FIRM_NAME_MAX) throw badRequest(`A firm's name is at most ${FIRM_NAME_MAX} characters.`);
    return name;
}

const taken = (retired: boolean) =>
    retired
        ? new ConflictError('The workspace has a retired firm with this name. Bring that one back to use it.', { reason: 'FIRM_NAME_RETIRED' })
        : new ConflictError('The workspace has a firm with this name already.', { reason: 'FIRM_NAME_TAKEN' });

/** Two people who write one name at once: the index refuses the second, in the words the check has for one who came later. */
async function named<T>(work: Promise<T>): Promise<T> {
    try {
        return await work;
    } catch (err) {
        if (typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'P2002') throw taken(false);
        throw err;
    }
}

// ─── Reading ────────────────────────────────────────────────────────────────

/**
 * The people the reader may be told of here: everybody of the workspace with a role in the module, and the guests of the
 * projects they see. A person is also told of whoever has no seat or is deactivated, marked: they are still from their firm (8.1d).
 */
async function peopleSeen(db: PrismaTx, ctx: RequestContext): Promise<FirmPerson[]> {
    const members: readonly NamedMember[] = isPersonContext(ctx) ? await PmMemberRepository.listNamed(db, ctx) : await PmMemberRepository.listNameable(db, ctx, null);
    const own = members.map((m): FirmPerson => ({ userId: m.id, name: m.name?.trim() || null, isGuest: false, ...(m.away ? { away: m.away } : {}) }));
    const v = await visibleProjects(ctx, db);
    const near = await ProjectAccessRepository.guestsAmong(db, ctx, v.kind === 'ALL' ? undefined : v.projectIds);
    const guests = (await PmMemberRepository.guests(db, ctx)).filter((g) => near.has(g.userId)).map((g) => ({ userId: g.userId, name: g.name, isGuest: true }));
    return [...own, ...guests].sort((a, b) => (a.name ?? '').localeCompare(b.name ?? '') || (a.userId < b.userId ? -1 : 1));
}

async function shown(db: PrismaTx, ctx: RequestContext): Promise<FirmsData> {
    const firms = await FirmRepository.list(db, ctx);
    const people = await peopleSeen(db, ctx);
    const firmOf = new Map((await FirmRepository.memberships(db, ctx)).map((m) => [m.userId, m.firmId]));
    const mayManage = mayManageFirms(ctx);
    return {
        firms: firms.map((f) => ({ id: f.id, name: f.name, retired: f.retired === true, people: people.filter((p) => firmOf.get(p.userId) === f.id) })),
        mayManage,
        without: mayManage ? people.filter((p) => !p.away && !firmOf.has(p.userId)) : [],
    };
}

/** Every firm of the workspace, with its people. */
export async function getFirms(ctx: RequestContext): Promise<FirmsData> {
    await assertCanReadFirms(ctx);
    return runInPmReadContext(ctx, (db) => shown(db, ctx));
}

/** The firms a page offers beside people: every one, for whoever is of the workspace. */
export const firmsForViewsInTx = (db: PrismaTx, ctx: RequestContext): Promise<FirmChoice[]> => FirmRepository.list(db, ctx);

// ─── The records ────────────────────────────────────────────────────────────

async function record(db: PrismaTx, ctx: RequestContext, firmId: string, action: string, details: string, operation: 'created' | 'updated', changedFields: string[], metadata?: Record<string, unknown>): Promise<void> {
    await logEvent(db, ctx, { action, entityType: 'Firm', entityId: firmId, details, detailsJson: { category: 'entity_lifecycle', entityName: 'Firm', operation, changedFields }, ...(metadata ? { metadata } : {}) });
}

export async function createFirm(ctx: RequestContext, input: { name: string }): Promise<{ firmId: string; firms: FirmsData }> {
    await assertCanManageFirms(ctx);
    const name = cleanName(input.name);
    return named(runInPmContext(ctx, async (db) => {
        const same = await FirmRepository.nameTaken(db, ctx, name);
        if (same) throw taken(same.retired);
        if ((await FirmRepository.count(db, ctx)) >= FIRMS_PER_WORKSPACE) throw new ConflictError('This workspace has as many firms as it may have.', { reason: 'FIRMS_LIMIT', max: FIRMS_PER_WORKSPACE });
        const firm = await FirmRepository.create(db, ctx, name);
        await record(db, ctx, firm.id, 'FIRM_CREATED', 'Added a firm', 'created', ['name']);
        return { firmId: firm.id, firms: await shown(db, ctx) };
    }));
}

/** Give a firm another name, retire it, or bring it back. */
export async function updateFirm(ctx: RequestContext, firmId: string, input: { name?: string; retired?: boolean }): Promise<FirmsData> {
    await assertCanManageFirms(ctx, firmId);
    const name = input.name === undefined ? undefined : cleanName(input.name);
    return named(runInPmContext(ctx, async (db) => {
        const firm = await FirmRepository.get(db, ctx, firmId);
        if (!firm) throw noFirm();
        if (name !== undefined && name !== firm.name) {
            const same = await FirmRepository.nameTaken(db, ctx, name, firmId);
            if (same) throw taken(same.retired);
            await FirmRepository.rename(db, ctx, firmId, name);
            await record(db, ctx, firmId, 'FIRM_RENAMED', 'Renamed a firm', 'updated', ['name']);
        }
        if (input.retired !== undefined && input.retired !== (firm.retired === true)) {
            await FirmRepository.setRetired(db, ctx, firmId, input.retired ? new Date() : null);
            await record(db, ctx, firmId, input.retired ? 'FIRM_RETIRED' : 'FIRM_BROUGHT_BACK', input.retired ? 'Retired a firm' : 'Brought back a firm', 'updated', ['retiredAt']);
        }
        return shown(db, ctx);
    }));
}

// ─── Who is from which ──────────────────────────────────────────────────────

/** A person the reader may be told of on the Firms page, or a 404 that says no more than that. Who is put in a firm may also be given work, so is not away. */
async function personHere(db: PrismaTx, ctx: RequestContext, userId: string, { toPutIn }: { toPutIn: boolean }): Promise<void> {
    const person = (await peopleSeen(db, ctx)).find((p) => p.userId === userId);
    if (person && !(toPutIn && person.away)) return;
    await refuseForSeat(db, ctx, [userId]);
    throw notFound('This person is not in the workspace.');
}

/** Say that a person is from this firm, in place of the one they were from. */
export async function putPersonInFirm(ctx: RequestContext, firmId: string, userId: string): Promise<FirmsData> {
    await assertCanManageFirms(ctx, firmId);
    return runInPmContext(ctx, async (db) => {
        await personHere(db, ctx, userId, { toPutIn: true });
        await setFirmOfPersonInTx(db, ctx, { userId, firmId, addedById: ctx.userId });
        return shown(db, ctx);
    });
}

export async function takePersonOutOfFirm(ctx: RequestContext, firmId: string, userId: string): Promise<FirmsData> {
    await assertCanManageFirms(ctx, firmId);
    return runInPmContext(ctx, async (db) => {
        await personHere(db, ctx, userId, { toPutIn: false });
        const [was] = await FirmRepository.memberships(db, ctx, [userId]);
        if (was?.firmId !== firmId) throw notFound('This person is not from this firm.');
        await FirmRepository.takeOut(db, ctx, userId);
        await record(db, ctx, firmId, 'FIRM_PERSON_CHANGED', 'Took a person out of a firm', 'updated', ['people'], { personUserId: userId, fromFirmId: firmId, toFirmId: null });
        return shown(db, ctx);
    });
}

/** The firm that may be named now, or a refusal. Held for the rest of the transaction. */
export async function offeredFirmInTx(db: PrismaTx, ctx: RequestContext, firmId: string): Promise<FirmChoice> {
    const firm = await FirmRepository.holdOffered(db, ctx, firmId);
    if (!firm) throw badRequest('This firm is not there any more, or is retired.', { reason: 'FIRM_NOT_OFFERED' });
    return firm;
}

/** Write which firm a person is from, with its audit entry; nothing where it says so already. The caller has asked whether it may. */
export async function setFirmOfPersonInTx(db: PrismaTx, ctx: RequestContext, { userId, firmId, addedById }: { userId: string; firmId: string; addedById: string }): Promise<void> {
    const [was] = await FirmRepository.memberships(db, ctx, [userId]);
    if (was?.firmId === firmId) return;
    await offeredFirmInTx(db, ctx, firmId);
    await FirmRepository.putIn(db, ctx, userId, firmId, addedById);
    await record(db, ctx, firmId, 'FIRM_PERSON_CHANGED', 'Said which firm a person is from', 'updated', ['people'], { personUserId: userId, fromFirmId: was?.firmId ?? null, toFirmId: firmId });
}
