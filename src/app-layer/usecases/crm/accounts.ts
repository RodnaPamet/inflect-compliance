/**
 * CRM accounts (Inflect Business P03.1): the companies and households a
 * workspace has a relationship with, and the company identifiers they carry.
 *
 * Reads need `crm.view` and see the team's records and the caller's own
 * private ones; a private account of somebody else is not found. Writes need
 * `crm.accounts_manage`, and only a private record's owner changes it. Who
 * sees a team account and who owns it is its owner's or a sales manager's to
 * change, and it stays the team's while somebody else has an open deal there.
 *
 * A company identifier is a CLAIM until a person verifies it. A verified
 * identifier is unique per workspace, kind and jurisdiction (a partial unique
 * index): verifying the same company number on a second account is refused,
 * naming the first only when the caller may see it. Two workspaces may hold
 * the same company.
 */
import type { CrmAccountStatus, CrmIdentifierKind, CrmRecordVisibility, Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, internal, notFound } from '@/lib/errors/types';
import { companyIdentifierValue, jurisdictionCode, nameKey } from '@/lib/crm/normalize';
import { assertCrm, assertMayEditRecord, assertMayPlaceRecord, maySwitchRecordVisibility, resolveRecordOwner, visiblePersonWhere, visibleRecordWhere } from './policy';
import { appendTimeline, crmName, isUniqueViolation, pageSize, staleVersion } from './records';
import { syncCrmAccountTaskReaders } from './tasks';
import { moduleTasksChanged } from '@/app-layer/usecases/task-module';
import { escapeLike } from '@/lib/db/like-text';

/** At most this many identifiers on one account. */
export const CRM_IDENTIFIERS_MAX = 10;
/** At most this many people listed on an account's profile. */
const PROFILE_PEOPLE_MAX = 200;

const accountSelect = {
    id: true,
    name: true,
    status: true,
    visibility: true,
    ownerUserId: true,
    source: true,
    version: true,
    createdAt: true,
    updatedAt: true,
} satisfies Prisma.CrmAccountSelect;

export type CrmAccountView = Prisma.CrmAccountGetPayload<{ select: typeof accountSelect }>;

const identifierSelect = {
    id: true,
    kind: true,
    jurisdiction: true,
    value: true,
    verified: true,
    verifiedAt: true,
} satisfies Prisma.CrmIdentifierSelect;

export type CrmIdentifierView = Prisma.CrmIdentifierGetPayload<{ select: typeof identifierSelect }>;

export interface CrmAccountProfile extends CrmAccountView {
    identifiers: CrmIdentifierView[];
    people: { personId: string; fullName: string; role: string | null }[];
    /** The leads this account was converted from: the original Lead link. */
    convertedFromLeadIds: string[];
}

export interface CrmIdentifierInput {
    kind: CrmIdentifierKind;
    jurisdiction: string;
    value: string;
}

function identifierData(input: CrmIdentifierInput): { kind: CrmIdentifierKind; jurisdiction: string; value: string } {
    const jurisdiction = jurisdictionCode(input.jurisdiction);
    if (!jurisdiction) throw badRequest('A company number needs its country.', { reason: 'CRM_JURISDICTION_REQUIRED' });
    const value = companyIdentifierValue(jurisdiction, input.value);
    if (!value) throw badRequest('The identifier is empty.', { reason: 'CRM_IDENTIFIER_EMPTY' });
    return { kind: input.kind, jurisdiction, value };
}

export interface ListCrmAccountsInput {
    status?: CrmAccountStatus;
    /** Search by name, accents and case ignored. */
    q?: string;
    limit?: number;
    cursor?: string;
    /** Only these, of the ones the caller sees. */
    ids?: readonly string[];
}

/** The accounts the caller may see, most recently changed first. */
export async function listCrmAccounts(
    ctx: RequestContext,
    input: ListCrmAccountsInput = {},
): Promise<{ items: CrmAccountView[]; nextCursor: string | null }> {
    await assertCrm(ctx, 'view', 'CrmAccount');
    const take = pageSize(input.limit);
    const key = nameKey(input.q);
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.crmAccount.findMany({
            where: {
                tenantId: ctx.tenantId,
                ...visibleRecordWhere(ctx),
                ...(input.status ? { status: input.status } : {}),
                ...(key ? { nameKey: { contains: escapeLike(key) } } : {}),
                // Beside the visibility above, never instead of it: an id the caller may not see is simply not in the answer.
                ...(input.ids ? { id: { in: [...input.ids] } } : {}),
            },
            orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
            take: take + 1,
            ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
            select: accountSelect,
        });
        const items = rows.slice(0, take);
        return { items, nextCursor: rows.length > take ? items[items.length - 1].id : null };
    });
}

async function readVisibleAccount(db: PrismaTx, ctx: RequestContext, accountId: string): Promise<CrmAccountView> {
    const account = await db.crmAccount.findFirst({
        where: { id: accountId, tenantId: ctx.tenantId, ...visibleRecordWhere(ctx) },
        select: accountSelect,
    });
    if (!account) throw notFound('Account not found.', { reason: 'CRM_ACCOUNT_NOT_FOUND' });
    return account;
}

/** One account's profile: identifiers, the people the caller may see, and the leads it came from. */
export async function getCrmAccount(ctx: RequestContext, accountId: string): Promise<CrmAccountProfile> {
    await assertCrm(ctx, 'view', 'CrmAccount', accountId);
    return runInTenantContext(ctx, async (db) => {
        const account = await readVisibleAccount(db, ctx, accountId);
        const [identifiers, links, leads] = await Promise.all([
            db.crmIdentifier.findMany({
                where: { tenantId: ctx.tenantId, accountId },
                select: identifierSelect,
                orderBy: [{ verified: 'desc' }, { createdAt: 'asc' }],
                take: CRM_IDENTIFIERS_MAX,
            }),
            db.crmAccountPerson.findMany({
                where: { tenantId: ctx.tenantId, accountId, person: visiblePersonWhere(ctx) },
                select: { role: true, person: { select: { id: true, fullName: true } } },
                orderBy: { createdAt: 'asc' },
                take: PROFILE_PEOPLE_MAX,
            }),
            db.crmLead.findMany({
                where: { tenantId: ctx.tenantId, convertedAccountId: accountId },
                select: { id: true },
                orderBy: { convertedAt: 'asc' },
                take: PROFILE_PEOPLE_MAX,
            }),
        ]);
        return {
            ...account,
            identifiers,
            people: links.map((l) => ({ personId: l.person.id, fullName: l.person.fullName, role: l.role })),
            convertedFromLeadIds: leads.map((l) => l.id),
        };
    });
}

export interface CreateCrmAccountInput {
    name: string;
    status?: CrmAccountStatus;
    visibility?: CrmRecordVisibility;
    /** Absent: the caller. Another member takes `crm.team_manage`. */
    ownerUserId?: string | null;
    identifiers?: CrmIdentifierInput[];
}

/** Record an account by hand. Its identifiers start unverified. */
export async function createCrmAccount(ctx: RequestContext, input: CreateCrmAccountInput): Promise<CrmAccountView> {
    await assertCrm(ctx, 'accounts_manage', 'CrmAccount');
    const name = crmName(input.name);
    if (!name) throw badRequest('The customer needs a name.', { reason: 'CRM_ACCOUNT_NAME_REQUIRED' });
    const identifiers = (input.identifiers ?? []).map(identifierData);
    if (identifiers.length > CRM_IDENTIFIERS_MAX) {
        throw badRequest('An account carries at most ten identifiers.', { reason: 'CRM_IDENTIFIERS_TOO_MANY' });
    }
    const visibility = input.visibility ?? 'TEAM';
    return runInTenantContext(ctx, async (db) => {
        const owner = await resolveRecordOwner(db, ctx, 'CrmAccount', '-', input.ownerUserId, visibility);
        const account = await db.crmAccount.create({
            data: {
                tenantId: ctx.tenantId,
                name,
                nameKey: nameKey(name),
                status: input.status ?? 'PROSPECT',
                visibility,
                ownerUserId: owner,
                source: 'MANUAL',
                createdByUserId: ctx.userId,
            },
            select: accountSelect,
        });
        if (identifiers.length > 0) {
            await db.crmIdentifier.createMany({
                data: identifiers.map((i) => ({ tenantId: ctx.tenantId, accountId: account.id, ...i })),
                skipDuplicates: true,
            });
        }
        await appendTimeline(db, ctx, { kind: 'ACCOUNT_CREATED', accountId: account.id });
        await logEvent(db, ctx, {
            action: 'CRM_ACCOUNT_CREATED',
            entityType: 'CrmAccount',
            entityId: account.id,
            details: 'Account created',
            detailsJson: { category: 'custom', event: 'crm_account_created', visibility, ownerUserId: owner },
        });
        return account;
    });
}

export interface UpdateCrmAccountInput {
    version: number;
    name?: string;
    status?: CrmAccountStatus;
    visibility?: CrmRecordVisibility;
    ownerUserId?: string | null;
}

/**
 * Whether an open deal at the account is not the caller's own. Making the
 * account private would take such a deal from whoever works it.
 */
async function hasOthersOpenDeals(db: PrismaTx, ctx: RequestContext, accountId: string): Promise<boolean> {
    const deal = await db.crmDeal.findFirst({
        where: {
            tenantId: ctx.tenantId,
            accountId,
            stage: { kind: 'OPEN' },
            OR: [{ ownerUserId: null }, { ownerUserId: { not: ctx.userId } }],
        },
        select: { id: true },
    });
    return deal !== null;
}

/** Why the edit window may not change who sees an account. */
export type CrmVisibilityLock = 'NOT_YOURS' | 'OTHERS_DEALS';

/** What `updateCrmAccount` would refuse a change of visibility for, or null; the screen offers it accordingly. */
export async function readCrmAccountVisibilityLock(
    ctx: RequestContext,
    account: Pick<CrmAccountView, 'id' | 'visibility' | 'ownerUserId'>,
): Promise<CrmVisibilityLock | null> {
    await assertCrm(ctx, 'view', 'CrmAccount', account.id);
    if (!maySwitchRecordVisibility(ctx, account)) return 'NOT_YOURS';
    if (account.visibility === 'PRIVATE') return null;
    return (await runInTenantContext(ctx, (db) => hasOthersOpenDeals(db, ctx, account.id))) ? 'OTHERS_DEALS' : null;
}

/**
 * Change an account the caller may see; a private one only by its owner, and
 * who sees or owns a team one only by its owner or a sales manager.
 */
export async function updateCrmAccount(
    ctx: RequestContext,
    accountId: string,
    input: UpdateCrmAccountInput,
): Promise<CrmAccountView> {
    await assertCrm(ctx, 'accounts_manage', 'CrmAccount', accountId);
    let tasksFollowed = false;
    const updated = await runInTenantContext(ctx, async (db) => {
        const account = await readVisibleAccount(db, ctx, accountId);
        await assertMayEditRecord(ctx, 'CrmAccount', account);
        if (account.version !== input.version) throw staleVersion('CrmAccount', account.version);
        const data: Prisma.CrmAccountUpdateManyMutationInput = {};
        if (input.name !== undefined) {
            const name = crmName(input.name);
            if (!name) throw badRequest('The customer needs a name.', { reason: 'CRM_ACCOUNT_NAME_REQUIRED' });
            data.name = name;
            data.nameKey = nameKey(name);
        }
        if (input.status) data.status = input.status;
        const visibility = input.visibility ?? account.visibility;
        if (input.visibility !== undefined || input.ownerUserId !== undefined) {
            const requested = input.ownerUserId !== undefined ? input.ownerUserId : account.ownerUserId;
            if (visibility !== account.visibility || requested !== account.ownerUserId) {
                await assertMayPlaceRecord(ctx, 'CrmAccount', account);
            }
            data.visibility = visibility;
            data.ownerUserId =
                requested === account.ownerUserId && visibility === 'TEAM'
                    ? requested
                    : await resolveRecordOwner(db, ctx, 'CrmAccount', account.id, requested, visibility);
            if (visibility === 'PRIVATE' && account.visibility === 'TEAM' && (await hasOthersOpenDeals(db, ctx, account.id))) {
                throw new ConflictError('This customer has an open deal that is not yours, so it stays visible to the team.', {
                    reason: 'CRM_ACCOUNT_HAS_OTHERS_DEALS',
                });
            }
        }
        const moved = await db.crmAccount.updateMany({
            where: { id: account.id, tenantId: ctx.tenantId, version: input.version },
            data: { ...data, version: { increment: 1 } },
        });
        if (moved.count === 0) throw staleVersion('CrmAccount', account.version);
        if (data.visibility !== undefined && data.visibility !== account.visibility) {
            // The account's tasks follow it: private to its owner, or the team's again.
            await syncCrmAccountTaskReaders(db, ctx, {
                id: account.id,
                visibility: data.visibility as CrmRecordVisibility,
                ownerUserId: (data.ownerUserId as string | null | undefined) ?? account.ownerUserId,
            });
            tasksFollowed = true;
        }
        await logEvent(db, ctx, {
            action: 'CRM_ACCOUNT_UPDATED',
            entityType: 'CrmAccount',
            entityId: account.id,
            details: 'Account updated',
            detailsJson: { category: 'custom', event: 'crm_account_updated', changed: Object.keys(data) },
        });
        return readVisibleAccount(db, ctx, accountId);
    });
    if (tasksFollowed) await moduleTasksChanged(ctx);
    return updated;
}

/** Add an unverified identifier to an account. The same claim twice is one row. */
export async function addCrmIdentifier(
    ctx: RequestContext,
    accountId: string,
    input: CrmIdentifierInput,
): Promise<CrmIdentifierView> {
    await assertCrm(ctx, 'accounts_manage', 'CrmAccount', accountId);
    const data = identifierData(input);
    return runInTenantContext(ctx, async (db) => {
        const account = await readVisibleAccount(db, ctx, accountId);
        await assertMayEditRecord(ctx, 'CrmAccount', account);
        const count = await db.crmIdentifier.count({ where: { tenantId: ctx.tenantId, accountId } });
        if (count >= CRM_IDENTIFIERS_MAX) {
            throw badRequest('An account carries at most ten identifiers.', { reason: 'CRM_IDENTIFIERS_TOO_MANY' });
        }
        await db.crmIdentifier.createMany({
            data: [{ tenantId: ctx.tenantId, accountId, ...data }],
            skipDuplicates: true,
        });
        const row = await db.crmIdentifier.findFirst({
            where: { tenantId: ctx.tenantId, accountId, ...data },
            select: identifierSelect,
        });
        if (!row) throw internal('CRM identifier missing after its insert');
        return row;
    });
}

/**
 * A person confirms an identifier against the registry. One verified holder
 * per workspace, kind and jurisdiction: a second is refused.
 */
export async function verifyCrmIdentifier(ctx: RequestContext, identifierId: string): Promise<CrmIdentifierView> {
    await assertCrm(ctx, 'accounts_manage', 'CrmIdentifier', identifierId);
    try {
        return await runInTenantContext(ctx, async (db) => {
            const identifier = await db.crmIdentifier.findFirst({
                where: { id: identifierId, tenantId: ctx.tenantId, account: visibleRecordWhere(ctx) },
                select: { ...identifierSelect, accountId: true, account: { select: { id: true, visibility: true, ownerUserId: true } } },
            });
            if (!identifier) throw notFound('Identifier not found.', { reason: 'CRM_IDENTIFIER_NOT_FOUND' });
            await assertMayEditRecord(ctx, 'CrmAccount', identifier.account);
            if (!identifier.verified) {
                await db.crmIdentifier.update({
                    where: { id: identifier.id },
                    data: { verified: true, verifiedAt: new Date(), verifiedByUserId: ctx.userId },
                });
                await logEvent(db, ctx, {
                    action: 'CRM_IDENTIFIER_VERIFIED',
                    entityType: 'CrmAccount',
                    entityId: identifier.accountId,
                    details: 'Company identifier verified',
                    detailsJson: {
                        category: 'custom',
                        event: 'crm_identifier_verified',
                        identifierId: identifier.id,
                        kind: identifier.kind,
                        jurisdiction: identifier.jurisdiction,
                    },
                });
            }
            const row = await db.crmIdentifier.findFirst({
                where: { id: identifier.id, tenantId: ctx.tenantId },
                select: identifierSelect,
            });
            return row as CrmIdentifierView;
        });
    } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        const holder = await runInTenantContext(ctx, async (db) => {
            const mine = await db.crmIdentifier.findFirst({
                where: { id: identifierId, tenantId: ctx.tenantId },
                select: { kind: true, jurisdiction: true, value: true },
            });
            if (!mine) return null;
            return db.crmIdentifier.findFirst({
                where: { tenantId: ctx.tenantId, verified: true, ...mine, account: visibleRecordWhere(ctx) },
                select: { accountId: true },
            });
        });
        throw new ConflictError('Another customer already carries this identifier, verified.', {
            reason: 'CRM_VERIFIED_IDENTIFIER_TAKEN',
            ...(holder ? { accountId: holder.accountId } : {}),
        });
    }
}

/** Put a person the caller may see at an account. The same pair twice is one link. */
export async function linkCrmPersonToAccount(
    ctx: RequestContext,
    accountId: string,
    input: { personId: string; role?: string | null },
): Promise<{ linked: boolean }> {
    await assertCrm(ctx, 'accounts_manage', 'CrmAccount', accountId);
    return runInTenantContext(ctx, async (db) => {
        const account = await readVisibleAccount(db, ctx, accountId);
        await assertMayEditRecord(ctx, 'CrmAccount', account);
        const person = await db.crmPerson.findFirst({
            where: { id: input.personId, tenantId: ctx.tenantId, ...visiblePersonWhere(ctx) },
            select: { id: true },
        });
        if (!person) throw notFound('Person not found.', { reason: 'CRM_PERSON_NOT_FOUND' });
        const created = await db.crmAccountPerson.createMany({
            data: [{ tenantId: ctx.tenantId, accountId, personId: person.id, role: crmName(input.role) }],
            skipDuplicates: true,
        });
        if (created.count > 0) {
            await appendTimeline(db, ctx, { kind: 'PERSON_LINKED', accountId, personId: person.id });
        }
        return { linked: created.count > 0 };
    });
}
