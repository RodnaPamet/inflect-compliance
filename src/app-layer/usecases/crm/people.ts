/**
 * CRM people (Inflect Business P03.1): the people a workspace knows, at one or
 * more accounts.
 *
 * A person's e-mail address and phone number are encrypted and matched only
 * by their keyed lookup hash. Neither is a unique person key: a shared mailbox
 * or a switchboard is not a person, so two people may carry the same address
 * and a match on it is a suggestion, never a merge.
 */
import type { CrmRecordVisibility, Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, notFound } from '@/lib/errors/types';
import { nameKey } from '@/lib/crm/normalize';
import { assertCrm, assertMayEditRecord, assertMayPlaceRecord, resolveRecordOwner, visiblePersonWhere, visibleRecordWhere } from './policy';
import { appendTimeline, crmEmail, crmName, crmPhone, pageSize, staleVersion } from './records';
import { escapeLike } from '@/lib/db/like-text';

/** At most this many accounts listed on a person's profile. */
const PROFILE_ACCOUNTS_MAX = 200;

const personSelect = {
    id: true,
    fullName: true,
    emailAddress: true,
    phoneNumber: true,
    visibility: true,
    ownerUserId: true,
    source: true,
    version: true,
    createdAt: true,
    updatedAt: true,
} satisfies Prisma.CrmPersonSelect;

export type CrmPersonView = Prisma.CrmPersonGetPayload<{ select: typeof personSelect }>;

export interface CrmPersonProfile extends CrmPersonView {
    accounts: { accountId: string; name: string; role: string | null }[];
}

export interface ListCrmPeopleInput {
    /** Search by name, accents and case ignored. */
    q?: string;
    limit?: number;
    cursor?: string;
    /** Only these, of the ones the caller sees. */
    ids?: readonly string[];
}

/** The people the caller may see, most recently changed first. */
export async function listCrmPeople(
    ctx: RequestContext,
    input: ListCrmPeopleInput = {},
): Promise<{ items: CrmPersonView[]; nextCursor: string | null }> {
    await assertCrm(ctx, 'view', 'CrmPerson');
    const take = pageSize(input.limit);
    const key = nameKey(input.q);
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.crmPerson.findMany({
            where: {
                tenantId: ctx.tenantId,
                ...visiblePersonWhere(ctx),
                ...(key ? { nameKey: { contains: escapeLike(key) } } : {}),
                // Beside the visibility above, never instead of it: an id the caller may not see is simply not in the answer.
                ...(input.ids ? { id: { in: [...input.ids] } } : {}),
            },
            orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
            take: take + 1,
            ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
            select: personSelect,
        });
        const items = rows.slice(0, take);
        return { items, nextCursor: rows.length > take ? items[items.length - 1].id : null };
    });
}

async function readVisiblePerson(db: PrismaTx, ctx: RequestContext, personId: string): Promise<CrmPersonView> {
    const person = await db.crmPerson.findFirst({
        where: { id: personId, tenantId: ctx.tenantId, ...visiblePersonWhere(ctx) },
        select: personSelect,
    });
    if (!person) throw notFound('Person not found.', { reason: 'CRM_PERSON_NOT_FOUND' });
    return person;
}

/** One person's profile, with the accounts the caller may see. */
export async function getCrmPerson(ctx: RequestContext, personId: string): Promise<CrmPersonProfile> {
    await assertCrm(ctx, 'view', 'CrmPerson', personId);
    return runInTenantContext(ctx, async (db) => {
        const person = await readVisiblePerson(db, ctx, personId);
        const links = await db.crmAccountPerson.findMany({
            where: { tenantId: ctx.tenantId, personId, account: visibleRecordWhere(ctx) },
            select: { role: true, account: { select: { id: true, name: true } } },
            orderBy: { createdAt: 'asc' },
            take: PROFILE_ACCOUNTS_MAX,
        });
        return {
            ...person,
            accounts: links.map((l) => ({ accountId: l.account.id, name: l.account.name, role: l.role })),
        };
    });
}

export interface CreateCrmPersonInput {
    fullName: string;
    email?: string | null;
    phone?: string | null;
    visibility?: CrmRecordVisibility;
    ownerUserId?: string | null;
    /** Put the person at this account the caller may change. */
    accountId?: string;
    role?: string | null;
}

/** Record a person by hand, optionally at an account. */
export async function createCrmPerson(ctx: RequestContext, input: CreateCrmPersonInput): Promise<CrmPersonView> {
    await assertCrm(ctx, 'accounts_manage', 'CrmPerson');
    const fullName = crmName(input.fullName);
    if (!fullName) throw badRequest('The person needs a name.', { reason: 'CRM_PERSON_NAME_REQUIRED' });
    const email = crmEmail(input.email);
    const phone = crmPhone(input.phone);
    const visibility = input.visibility ?? 'TEAM';
    return runInTenantContext(ctx, async (db) => {
        const owner = await resolveRecordOwner(db, ctx, 'CrmPerson', '-', input.ownerUserId, visibility);
        let accountId: string | null = null;
        if (input.accountId) {
            const account = await db.crmAccount.findFirst({
                where: { id: input.accountId, tenantId: ctx.tenantId, ...visibleRecordWhere(ctx) },
                select: { id: true, visibility: true, ownerUserId: true },
            });
            if (!account) throw notFound('Account not found.', { reason: 'CRM_ACCOUNT_NOT_FOUND' });
            await assertMayEditRecord(ctx, 'CrmAccount', account);
            accountId = account.id;
        }
        const person = await db.crmPerson.create({
            data: {
                tenantId: ctx.tenantId,
                fullName,
                nameKey: nameKey(fullName),
                ...email,
                ...phone,
                visibility,
                ownerUserId: owner,
                source: 'MANUAL',
                createdByUserId: ctx.userId,
            },
            select: personSelect,
        });
        await appendTimeline(db, ctx, { kind: 'PERSON_CREATED', personId: person.id });
        if (accountId) {
            await db.crmAccountPerson.create({
                data: { tenantId: ctx.tenantId, accountId, personId: person.id, role: crmName(input.role) },
            });
            await appendTimeline(db, ctx, { kind: 'PERSON_LINKED', accountId, personId: person.id });
        }
        await logEvent(db, ctx, {
            action: 'CRM_PERSON_CREATED',
            entityType: 'CrmPerson',
            entityId: person.id,
            details: 'Person created',
            detailsJson: { category: 'custom', event: 'crm_person_created', visibility, ownerUserId: owner },
        });
        return person;
    });
}

export interface UpdateCrmPersonInput {
    version: number;
    fullName?: string;
    email?: string | null;
    phone?: string | null;
    visibility?: CrmRecordVisibility;
    ownerUserId?: string | null;
}

/**
 * Change a person the caller may see; a private one only by its owner, and
 * who sees or owns a team one only by its owner or a sales manager.
 */
export async function updateCrmPerson(
    ctx: RequestContext,
    personId: string,
    input: UpdateCrmPersonInput,
): Promise<CrmPersonView> {
    await assertCrm(ctx, 'accounts_manage', 'CrmPerson', personId);
    return runInTenantContext(ctx, async (db) => {
        const person = await readVisiblePerson(db, ctx, personId);
        await assertMayEditRecord(ctx, 'CrmPerson', person);
        if (person.version !== input.version) throw staleVersion('CrmPerson', person.version);
        const data: Prisma.CrmPersonUpdateManyMutationInput = {};
        if (input.fullName !== undefined) {
            const fullName = crmName(input.fullName);
            if (!fullName) throw badRequest('The person needs a name.', { reason: 'CRM_PERSON_NAME_REQUIRED' });
            data.fullName = fullName;
            data.nameKey = nameKey(fullName);
        }
        if (input.email !== undefined) Object.assign(data, crmEmail(input.email));
        if (input.phone !== undefined) Object.assign(data, crmPhone(input.phone));
        const visibility = input.visibility ?? person.visibility;
        if (input.visibility !== undefined || input.ownerUserId !== undefined) {
            const requested = input.ownerUserId !== undefined ? input.ownerUserId : person.ownerUserId;
            if (visibility !== person.visibility || requested !== person.ownerUserId) {
                await assertMayPlaceRecord(ctx, 'CrmPerson', person);
            }
            data.visibility = visibility;
            data.ownerUserId =
                requested === person.ownerUserId && visibility === 'TEAM'
                    ? requested
                    : await resolveRecordOwner(db, ctx, 'CrmPerson', person.id, requested, visibility);
        }
        const moved = await db.crmPerson.updateMany({
            where: { id: person.id, tenantId: ctx.tenantId, version: input.version },
            data: { ...data, version: { increment: 1 } },
        });
        if (moved.count === 0) throw staleVersion('CrmPerson', person.version);
        await logEvent(db, ctx, {
            action: 'CRM_PERSON_UPDATED',
            entityType: 'CrmPerson',
            entityId: person.id,
            details: 'Person updated',
            detailsJson: {
                category: 'custom',
                event: 'crm_person_updated',
                changed: Object.keys(data).filter((k) => k !== 'emailHash' && k !== 'phoneHash'),
            },
        });
        return readVisiblePerson(db, ctx, personId);
    });
}
