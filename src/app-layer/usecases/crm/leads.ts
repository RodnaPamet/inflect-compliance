/**
 * CRM leads (Inflect Business P03.1): a prospect before it is a customer.
 *
 * A lead is created by a seller, by an intake form (P03.1b) or by an import
 * (P03.3), always through `insertCrmLead`. The same submission recorded twice
 * is ONE lead: a `submissionKey` is unique per workspace and the insert is
 * `ON CONFLICT DO NOTHING`, so a replay, even a concurrent one, returns the
 * lead the first submission made and writes nothing else.
 *
 * Converting a lead is one transaction. It CLAIMS the lead first (a
 * conditional version bump), so of two simultaneous conversions one waits on
 * the row and then finds the lead converted and returns that result. A
 * converted lead is final (trigger `crm_lead_conversion_final`) and recorded
 * converted once (`CrmTimelineEvent_one_conversion_per_lead`): repeating a
 * conversion keeps one customer link and one event. The lead stays, linked to
 * what it became, with its source, owner, notes and history.
 *
 * Matching: an exact VERIFIED company identifier is the only identity. A name
 * that looks alike, or an e-mail address another person shares, is a
 * suggestion a seller decides on, never applied, and never drawn from a
 * private record the caller cannot see.
 */
import type { CrmLeadStatus, CrmRecordSource, Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, internal, notFound } from '@/lib/errors/types';
import { companyIdentifierValue, jurisdictionCode, nameKey } from '@/lib/crm/normalize';
import { scoreNames } from '@/lib/identity/reconcile/similarity';
import { seatedOf } from '@/lib/server/module-seat-people';
import {
    assertCrm,
    assertMayEditRecord,
    assertMayWorkLead,
    resolveRecordOwner,
    visibleLeadWhere,
    visiblePersonWhere,
    visibleRecordWhere,
} from './policy';
import { appendTimeline, crmEmail, crmName, crmPhone, crmText, pageSize, staleVersion } from './records';
import { escapeLike } from '@/lib/db/like-text';

export const CRM_DISQUALIFY_REASONS = ['NOT_A_FIT', 'NO_BUDGET', 'NO_RESPONSE', 'DUPLICATE', 'SPAM', 'OTHER'] as const;
export type CrmDisqualifyReason = (typeof CRM_DISQUALIFY_REASONS)[number];

/** A submission key's longest form, in characters. */
export const CRM_SUBMISSION_KEY_MAX = 200;

/** Name similarity at or above this is offered as a suggestion. */
export const CRM_SIMILARITY_SUGGEST_AT = 0.85;
/** At most this many suggestions of each kind. */
export const CRM_SUGGESTIONS_MAX = 5;
/** Candidates read for a similarity comparison, at most. */
const SIMILARITY_CANDIDATES = 200;

/** A lead still being worked: an enquiry about the same contact joins it. */
export const CRM_OPEN_LEAD_STATUSES: readonly CrmLeadStatus[] = ['NEW', 'QUALIFIED'];
const OPEN_STATUSES: CrmLeadStatus[] = [...CRM_OPEN_LEAD_STATUSES];

const leadSelect = {
    id: true,
    status: true,
    source: true,
    sourceCode: true,
    companyName: true,
    personName: true,
    emailAddress: true,
    phoneNumber: true,
    companyNumber: true,
    companyJurisdiction: true,
    enquiry: true,
    ownerUserId: true,
    assignedAt: true,
    disqualifiedReason: true,
    convertedAccountId: true,
    convertedPersonId: true,
    convertedAt: true,
    version: true,
    createdAt: true,
    updatedAt: true,
} satisfies Prisma.CrmLeadSelect;

export type CrmLeadView = Prisma.CrmLeadGetPayload<{ select: typeof leadSelect }>;

/** What a lead says about the prospect, as typed. */
export interface CrmLeadFields {
    companyName?: string | null;
    personName?: string | null;
    email?: string | null;
    phone?: string | null;
    companyNumber?: string | null;
    companyJurisdiction?: string | null;
    message?: string | null;
}

/** The lead's fields as stored. Refuses a lead that says nothing. */
function leadData(fields: CrmLeadFields) {
    const companyName = crmName(fields.companyName);
    const personName = crmName(fields.personName);
    const { emailAddress, emailHash } = crmEmail(fields.email);
    const { phoneNumber, phoneHash } = crmPhone(fields.phone);
    if (!companyName && !personName && !emailAddress && !phoneNumber) {
        throw badRequest('A lead needs a name, a company, an e-mail address or a phone number.', {
            reason: 'CRM_LEAD_EMPTY',
        });
    }
    let companyNumber: string | null = null;
    let companyJurisdiction: string | null = null;
    if (fields.companyNumber && fields.companyNumber.trim()) {
        companyJurisdiction = jurisdictionCode(fields.companyJurisdiction);
        if (!companyJurisdiction) {
            throw badRequest('A company number needs its country.', { reason: 'CRM_JURISDICTION_REQUIRED' });
        }
        companyNumber = companyIdentifierValue(companyJurisdiction, fields.companyNumber);
    }
    return {
        companyName,
        companyNameKey: companyName ? nameKey(companyName) : null,
        personName,
        personNameKey: personName ? nameKey(personName) : null,
        emailAddress,
        emailHash,
        phoneNumber,
        phoneHash,
        companyNumber,
        companyJurisdiction: companyNumber ? companyJurisdiction : null,
        enquiry: crmText(fields.message),
    };
}

function submissionKeyOf(value: string | null | undefined): string | null {
    const key = (value ?? '').trim();
    if (!key) return null;
    if (key.length > CRM_SUBMISSION_KEY_MAX) {
        throw badRequest('The submission key is too long.', { reason: 'CRM_SUBMISSION_KEY_TOO_LONG' });
    }
    return key;
}

/**
 * The one writer of a new lead, inside the caller's transaction. A
 * `submissionKey` already recorded returns that lead, `replayed`, and writes
 * nothing. The caller has asked the gate, the key and the owner.
 */
export async function insertCrmLead(
    db: PrismaTx,
    ctx: RequestContext,
    fields: CrmLeadFields,
    opts: {
        source: CrmRecordSource;
        ownerUserId: string | null;
        submissionKey?: string | null;
        /** Where the lead came from, as the team names it (an intake form's source code). */
        sourceCode?: string | null;
        /** More ids for the LEAD_CREATED fact (the form, why nobody was assigned). Ids and codes only. */
        createdFacts?: Record<string, string | number | null>;
    },
): Promise<{ lead: CrmLeadView; replayed: boolean }> {
    const data = leadData(fields);
    const submissionKey = submissionKeyOf(opts.submissionKey);
    const now = new Date();
    const row = {
        tenantId: ctx.tenantId,
        source: opts.source,
        ...data,
        ownerUserId: opts.ownerUserId,
        assignedAt: opts.ownerUserId ? now : null,
        submissionKey,
        sourceCode: opts.sourceCode ?? null,
        createdByUserId: ctx.userId,
    };

    let lead: CrmLeadView;
    if (submissionKey) {
        const inserted = await db.crmLead.createMany({ data: [row], skipDuplicates: true });
        const found = await db.crmLead.findFirst({
            where: { tenantId: ctx.tenantId, submissionKey },
            select: leadSelect,
        });
        if (!found) throw internal('CRM lead missing after its insert');
        if (inserted.count === 0) return { lead: found, replayed: true };
        lead = found;
    } else {
        lead = await db.crmLead.create({ data: row, select: leadSelect });
    }

    await appendTimeline(db, ctx, {
        kind: 'LEAD_CREATED',
        leadId: lead.id,
        data: { ...(opts.createdFacts ?? {}), source: opts.source },
    });
    if (lead.ownerUserId) {
        await appendTimeline(db, ctx, {
            kind: 'LEAD_ASSIGNED',
            leadId: lead.id,
            data: { ownerUserId: lead.ownerUserId },
        });
    }
    await logEvent(db, ctx, {
        action: 'CRM_LEAD_CREATED',
        entityType: 'CrmLead',
        entityId: lead.id,
        details: 'Lead created',
        detailsJson: {
            category: 'custom',
            event: 'crm_lead_created',
            source: opts.source,
            ownerUserId: lead.ownerUserId,
            replayKey: submissionKey ? true : false,
        },
    });
    return { lead, replayed: false };
}

export interface CreateCrmLeadInput extends CrmLeadFields {
    /** Absent: the caller owns it. Null: the review queue. An id: that member (`crm.team_manage`). */
    ownerUserId?: string | null;
    submissionKey?: string | null;
}

/** A seller records a lead by hand. */
export async function createCrmLead(
    ctx: RequestContext,
    input: CreateCrmLeadInput,
): Promise<{ lead: CrmLeadView; replayed: boolean }> {
    await assertCrm(ctx, 'leads_manage', 'CrmLead');
    return runInTenantContext(ctx, async (db) => {
        const owner =
            input.ownerUserId === null
                ? null
                : await resolveRecordOwner(db, ctx, 'CrmLead', '-', input.ownerUserId, 'TEAM');
        const result = await insertCrmLead(db, ctx, input, {
            source: 'MANUAL',
            ownerUserId: owner,
            submissionKey: input.submissionKey,
        });
        if (result.replayed) await assertSameLeadReplay(db, ctx, result.lead.id, input);
        return result;
    });
}

/**
 * A repeated key returns the recorded lead only to the person who recorded it,
 * and only for the same lead: another person's key, or other fields under the
 * same key, is refused (409) and names nothing about the recorded lead.
 */
async function assertSameLeadReplay(db: PrismaTx, ctx: RequestContext, leadId: string, input: CrmLeadFields): Promise<void> {
    const recorded = await db.crmLead.findFirst({
        where: { id: leadId, tenantId: ctx.tenantId },
        select: {
            createdByUserId: true,
            companyNameKey: true,
            personNameKey: true,
            emailHash: true,
            phoneHash: true,
            companyNumber: true,
            companyJurisdiction: true,
            enquiry: true,
        },
    });
    const asked = leadData(input);
    const same =
        !!recorded &&
        recorded.createdByUserId === ctx.userId &&
        recorded.companyNameKey === asked.companyNameKey &&
        recorded.personNameKey === asked.personNameKey &&
        recorded.emailHash === asked.emailHash &&
        recorded.phoneHash === asked.phoneHash &&
        recorded.companyNumber === asked.companyNumber &&
        recorded.companyJurisdiction === asked.companyJurisdiction &&
        (recorded.enquiry ?? null) === asked.enquiry;
    if (!same) {
        throw new ConflictError('That key was already used for another lead.', { reason: 'CRM_LEAD_KEY_REUSED' });
    }
}

export interface ListCrmLeadsInput {
    /** One status, or `OPEN` for every status still being worked (New and Qualified). */
    status?: CrmLeadStatus | 'OPEN';
    /** `mine`: owned by the caller. `unassigned`: the review queue. Default: every lead the caller may see. */
    queue?: 'mine' | 'unassigned' | 'all';
    limit?: number;
    cursor?: string;
}

/** The leads the caller may see, newest first. */
export async function listCrmLeads(
    ctx: RequestContext,
    input: ListCrmLeadsInput = {},
): Promise<{ items: CrmLeadView[]; nextCursor: string | null }> {
    await assertCrm(ctx, 'view', 'CrmLead');
    const take = pageSize(input.limit);
    const queue: Prisma.CrmLeadWhereInput =
        input.queue === 'mine'
            ? { ownerUserId: ctx.userId }
            : input.queue === 'unassigned'
              ? { ownerUserId: null }
              : {};
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.crmLead.findMany({
            where: {
                tenantId: ctx.tenantId,
                AND: [visibleLeadWhere(ctx), queue],
                ...(input.status === 'OPEN'
                    ? { status: { in: OPEN_STATUSES } }
                    : input.status
                      ? { status: input.status }
                      : {}),
            },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: take + 1,
            ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
            select: leadSelect,
        });
        const items = rows.slice(0, take);
        return { items, nextCursor: rows.length > take ? items[items.length - 1].id : null };
    });
}

async function readVisibleLead(db: PrismaTx, ctx: RequestContext, leadId: string): Promise<CrmLeadView> {
    const lead = await db.crmLead.findFirst({
        where: { id: leadId, tenantId: ctx.tenantId, ...visibleLeadWhere(ctx) },
        select: leadSelect,
    });
    if (!lead) throw notFound('Lead not found.', { reason: 'CRM_LEAD_NOT_FOUND' });
    return lead;
}

/** One lead the caller may see. A lead they may not see is not found. */
export async function getCrmLead(ctx: RequestContext, leadId: string): Promise<CrmLeadView> {
    await assertCrm(ctx, 'view', 'CrmLead', leadId);
    return runInTenantContext(ctx, (db) => readVisibleLead(db, ctx, leadId));
}

/**
 * Move a lead by a conditional write on the version the caller read. Zero
 * rows means somebody else moved it first.
 */
async function moveLead(
    db: PrismaTx,
    ctx: RequestContext,
    lead: CrmLeadView,
    version: number,
    statuses: CrmLeadStatus[],
    data: Prisma.CrmLeadUpdateManyMutationInput,
): Promise<void> {
    if (lead.version !== version) throw staleVersion('CrmLead', lead.version);
    const moved = await db.crmLead.updateMany({
        where: { id: lead.id, tenantId: ctx.tenantId, version, status: { in: statuses } },
        data: { ...data, version: { increment: 1 } },
    });
    if (moved.count === 0) throw staleVersion('CrmLead', lead.version);
}

function refuseClosed(lead: CrmLeadView): void {
    if (!OPEN_STATUSES.includes(lead.status)) {
        throw new ConflictError('This lead is closed.', { reason: 'CRM_LEAD_CLOSED', status: lead.status });
    }
}

/** A sales manager gives a lead to a member, or back to the review queue (null). */
export async function assignCrmLead(
    ctx: RequestContext,
    leadId: string,
    input: { ownerUserId: string | null; version: number },
): Promise<CrmLeadView> {
    await assertCrm(ctx, 'team_manage', 'CrmLead', leadId);
    return runInTenantContext(ctx, async (db) => {
        const lead = await readVisibleLead(db, ctx, leadId);
        refuseClosed(lead);
        if (input.ownerUserId) {
            await resolveRecordOwner(db, ctx, 'CrmLead', lead.id, input.ownerUserId, 'TEAM');
        }
        await moveLead(db, ctx, lead, input.version, OPEN_STATUSES, {
            ownerUserId: input.ownerUserId,
            assignedAt: input.ownerUserId ? new Date() : null,
        });
        await appendTimeline(db, ctx, {
            kind: 'LEAD_ASSIGNED',
            leadId: lead.id,
            data: { fromUserId: lead.ownerUserId, ownerUserId: input.ownerUserId },
        });
        await logEvent(db, ctx, {
            action: 'CRM_LEAD_ASSIGNED',
            entityType: 'CrmLead',
            entityId: lead.id,
            details: 'Lead assigned',
            detailsJson: {
                category: 'custom',
                event: 'crm_lead_assigned',
                fromUserId: lead.ownerUserId,
                targetUserId: input.ownerUserId,
            },
        });
        return readVisibleLead(db, ctx, leadId);
    });
}

/** The lead's owner or a sales manager marks a new lead qualified. */
export async function qualifyCrmLead(
    ctx: RequestContext,
    leadId: string,
    input: { version: number },
): Promise<CrmLeadView> {
    await assertCrm(ctx, 'leads_manage', 'CrmLead', leadId);
    return runInTenantContext(ctx, async (db) => {
        const lead = await readVisibleLead(db, ctx, leadId);
        await assertMayWorkLead(ctx, lead);
        if (lead.status !== 'NEW') {
            throw new ConflictError('Only a new lead can be qualified.', { reason: 'CRM_LEAD_NOT_NEW' });
        }
        await moveLead(db, ctx, lead, input.version, ['NEW'], { status: 'QUALIFIED' });
        await appendTimeline(db, ctx, { kind: 'LEAD_QUALIFIED', leadId: lead.id });
        await logEvent(db, ctx, {
            action: 'CRM_LEAD_QUALIFIED',
            entityType: 'CrmLead',
            entityId: lead.id,
            details: 'Lead qualified',
            detailsJson: { category: 'custom', event: 'crm_lead_qualified' },
        });
        return readVisibleLead(db, ctx, leadId);
    });
}

/** The lead's owner or a sales manager closes an open lead, with a reason code. */
export async function disqualifyCrmLead(
    ctx: RequestContext,
    leadId: string,
    input: { version: number; reason: CrmDisqualifyReason },
): Promise<CrmLeadView> {
    await assertCrm(ctx, 'leads_manage', 'CrmLead', leadId);
    if (!(CRM_DISQUALIFY_REASONS as readonly string[]).includes(input.reason)) {
        throw badRequest('Choose a reason from the list.', { reason: 'CRM_DISQUALIFY_REASON_UNKNOWN' });
    }
    return runInTenantContext(ctx, async (db) => {
        const lead = await readVisibleLead(db, ctx, leadId);
        await assertMayWorkLead(ctx, lead);
        refuseClosed(lead);
        await moveLead(db, ctx, lead, input.version, OPEN_STATUSES, {
            status: 'DISQUALIFIED',
            disqualifiedReason: input.reason,
        });
        await appendTimeline(db, ctx, {
            kind: 'LEAD_DISQUALIFIED',
            leadId: lead.id,
            data: { reason: input.reason },
        });
        await logEvent(db, ctx, {
            action: 'CRM_LEAD_DISQUALIFIED',
            entityType: 'CrmLead',
            entityId: lead.id,
            details: 'Lead disqualified',
            detailsJson: { category: 'custom', event: 'crm_lead_disqualified', reason: input.reason },
        });
        return readVisibleLead(db, ctx, leadId);
    });
}

export interface ConvertCrmLeadInput {
    /** The version of the lead the caller read. */
    version: number;
    /** Convert into this account the caller may see and change. Absent: create one from the lead. */
    accountId?: string;
    /** The new account's name. Default: the lead's company, else its person. */
    accountName?: string;
    /** Link this person the caller may see. Absent: create one from the lead when it names a person. */
    personId?: string;
    /** False: link no person at all. */
    createPerson?: boolean;
}

export interface CrmLeadConversion {
    leadId: string;
    accountId: string;
    personId: string | null;
    /** True when the lead was already converted: nothing was written. */
    replayed: boolean;
    accountCreated: boolean;
    personCreated: boolean;
}

function replayOf(lead: { id: string; convertedAccountId: string | null; convertedPersonId: string | null }): CrmLeadConversion {
    return {
        leadId: lead.id,
        accountId: lead.convertedAccountId as string,
        personId: lead.convertedPersonId,
        replayed: true,
        accountCreated: false,
        personCreated: false,
    };
}

/**
 * Convert a lead into a customer, once, in one transaction. A repeat (or the
 * loser of a simultaneous conversion) returns the first result and writes
 * nothing. Creating an account whose company number another account already
 * carries VERIFIED is refused: that customer exists, so convert into it.
 */
export async function convertCrmLead(
    ctx: RequestContext,
    leadId: string,
    input: ConvertCrmLeadInput,
): Promise<CrmLeadConversion> {
    await assertCrm(ctx, 'leads_manage', 'CrmLead', leadId);
    await assertCrm(ctx, 'accounts_manage', 'CrmLead', leadId);
    return runInTenantContext(ctx, async (db) => {
        const lead = await readVisibleLead(db, ctx, leadId);
        if (lead.status === 'CONVERTED') return replayOf(lead);
        await assertMayWorkLead(ctx, lead);
        if (lead.status === 'DISQUALIFIED') {
            throw new ConflictError('A disqualified lead cannot be converted.', { reason: 'CRM_LEAD_DISQUALIFIED' });
        }
        if (lead.version !== input.version) throw staleVersion('CrmLead', lead.version);

        // The claim: a conversion running beside this one waits here on the
        // row, then matches nothing and finds the lead converted.
        const claimed = await db.crmLead.updateMany({
            where: { id: lead.id, tenantId: ctx.tenantId, version: input.version, status: { in: OPEN_STATUSES } },
            data: { version: { increment: 1 } },
        });
        if (claimed.count === 0) {
            const now = await db.crmLead.findFirst({
                where: { id: lead.id, tenantId: ctx.tenantId },
                select: { id: true, status: true, version: true, convertedAccountId: true, convertedPersonId: true },
            });
            if (now?.status === 'CONVERTED') return replayOf(now);
            throw staleVersion('CrmLead', now?.version ?? lead.version);
        }

        // Whoever converts takes over from a person without a seat, who could open neither record.
        const led = lead.ownerUserId;
        const owner = led !== null && (await seatedOf(db, ctx.tenantId, 'CRM', [led])).length === 1 ? led : ctx.userId;
        let accountId: string;
        let accountCreated = false;
        if (input.accountId) {
            const account = await db.crmAccount.findFirst({
                where: { id: input.accountId, tenantId: ctx.tenantId, ...visibleRecordWhere(ctx) },
                select: { id: true, visibility: true, ownerUserId: true, status: true, version: true },
            });
            if (!account) throw notFound('Account not found.', { reason: 'CRM_ACCOUNT_NOT_FOUND' });
            await assertMayEditRecord(ctx, 'CrmAccount', account);
            accountId = account.id;
            if (account.status !== 'CUSTOMER') {
                await db.crmAccount.updateMany({
                    where: { id: account.id, tenantId: ctx.tenantId },
                    data: { status: 'CUSTOMER', version: { increment: 1 } },
                });
            }
        } else {
            const name = crmName(input.accountName) ?? lead.companyName ?? lead.personName;
            if (!name) {
                throw badRequest('The customer needs a name.', { reason: 'CRM_ACCOUNT_NAME_REQUIRED' });
            }
            if (lead.companyNumber && lead.companyJurisdiction) {
                const verified = await db.crmIdentifier.findFirst({
                    where: {
                        tenantId: ctx.tenantId,
                        kind: 'COMPANY_NUMBER',
                        jurisdiction: lead.companyJurisdiction,
                        value: lead.companyNumber,
                        verified: true,
                    },
                    select: { account: { select: { id: true, visibility: true, ownerUserId: true } } },
                });
                if (verified) {
                    const a = verified.account;
                    const visible = a.visibility === 'TEAM' || a.ownerUserId === ctx.userId;
                    throw new ConflictError(
                        'A customer with this verified company number already exists. Convert the lead into that customer.',
                        { reason: 'CRM_VERIFIED_ACCOUNT_EXISTS', ...(visible ? { accountId: a.id } : {}) },
                    );
                }
            }
            const account = await db.crmAccount.create({
                data: {
                    tenantId: ctx.tenantId,
                    name,
                    nameKey: nameKey(name),
                    status: 'CUSTOMER',
                    visibility: 'TEAM',
                    ownerUserId: owner,
                    source: lead.source,
                    createdByUserId: ctx.userId,
                },
                select: { id: true },
            });
            accountId = account.id;
            accountCreated = true;
            if (lead.companyNumber && lead.companyJurisdiction) {
                await db.crmIdentifier.create({
                    data: {
                        tenantId: ctx.tenantId,
                        accountId,
                        kind: 'COMPANY_NUMBER',
                        jurisdiction: lead.companyJurisdiction,
                        value: lead.companyNumber,
                    },
                });
            }
            await appendTimeline(db, ctx, {
                kind: 'ACCOUNT_CREATED',
                accountId,
                leadId: lead.id,
                data: { fromLeadId: lead.id },
            });
        }

        let personId: string | null = null;
        let personCreated = false;
        if (input.personId) {
            const person = await db.crmPerson.findFirst({
                where: { id: input.personId, tenantId: ctx.tenantId, ...visiblePersonWhere(ctx) },
                select: { id: true },
            });
            if (!person) throw notFound('Person not found.', { reason: 'CRM_PERSON_NOT_FOUND' });
            personId = person.id;
        } else if (input.createPerson !== false && lead.personName) {
            const full = await db.crmLead.findFirst({
                where: { id: lead.id, tenantId: ctx.tenantId },
                select: { emailHash: true, phoneHash: true },
            });
            const person = await db.crmPerson.create({
                data: {
                    tenantId: ctx.tenantId,
                    fullName: lead.personName,
                    nameKey: nameKey(lead.personName),
                    emailAddress: lead.emailAddress,
                    emailHash: lead.emailAddress ? (full?.emailHash ?? null) : null,
                    phoneNumber: lead.phoneNumber,
                    phoneHash: lead.phoneNumber ? (full?.phoneHash ?? null) : null,
                    visibility: 'TEAM',
                    ownerUserId: owner,
                    source: lead.source,
                    createdByUserId: ctx.userId,
                },
                select: { id: true },
            });
            personId = person.id;
            personCreated = true;
            await appendTimeline(db, ctx, {
                kind: 'PERSON_CREATED',
                personId,
                leadId: lead.id,
                data: { fromLeadId: lead.id },
            });
        }
        if (personId) {
            const linked = await db.crmAccountPerson.createMany({
                data: [{ tenantId: ctx.tenantId, accountId, personId }],
                skipDuplicates: true,
            });
            if (linked.count > 0) {
                await appendTimeline(db, ctx, { kind: 'PERSON_LINKED', accountId, personId });
            }
        }

        await db.crmLead.updateMany({
            where: { id: lead.id, tenantId: ctx.tenantId, version: input.version + 1 },
            data: {
                status: 'CONVERTED',
                convertedAccountId: accountId,
                convertedPersonId: personId,
                convertedAt: new Date(),
                convertedByUserId: ctx.userId,
                version: { increment: 1 },
            },
        });
        await appendTimeline(db, ctx, {
            kind: 'LEAD_CONVERTED',
            leadId: lead.id,
            accountId,
            personId,
            data: { accountCreated, personCreated },
        });
        await logEvent(db, ctx, {
            action: 'CRM_LEAD_CONVERTED',
            entityType: 'CrmLead',
            entityId: lead.id,
            details: 'Lead converted',
            detailsJson: {
                category: 'custom',
                event: 'crm_lead_converted',
                accountId,
                personId,
                accountCreated,
                personCreated,
            },
        });
        return { leadId: lead.id, accountId, personId, replayed: false, accountCreated, personCreated };
    });
}

export interface CrmMatchSuggestion {
    id: string;
    name: string;
    /** Why it is offered. Only VERIFIED_COMPANY_NUMBER is an identity; the rest are for a person to judge. */
    basis: 'VERIFIED_COMPANY_NUMBER' | 'NAME_SIMILARITY' | 'SAME_EMAIL' | 'SAME_PHONE';
    /** Name similarity, 0..1, for NAME_SIMILARITY. */
    score?: number;
}

/** Tokens of a name key worth a `contains` search: three characters or more. */
function searchTokens(key: string): string[] {
    return Array.from(new Set(key.split(' ').filter((t) => t.length >= 3))).slice(0, 5);
}

function bySimilarity<T extends { id: string; name: string }>(target: string, rows: T[]): CrmMatchSuggestion[] {
    return rows
        .map((r) => ({ r, score: scoreNames(target, r.name).best }))
        .filter((x) => x.score >= CRM_SIMILARITY_SUGGEST_AT)
        .sort((a, b) => b.score - a.score || a.r.id.localeCompare(b.r.id))
        .slice(0, CRM_SUGGESTIONS_MAX)
        .map((x) => ({ id: x.r.id, name: x.r.name, basis: 'NAME_SIMILARITY' as const, score: Math.round(x.score * 1000) / 1000 }));
}

/**
 * What a lead might already be: accounts carrying its company number
 * VERIFIED first, then accounts and people whose names look alike or who share
 * its address or number. Never a record the caller cannot see.
 */
export async function suggestCrmLeadMatches(
    ctx: RequestContext,
    leadId: string,
): Promise<{ accounts: CrmMatchSuggestion[]; people: CrmMatchSuggestion[] }> {
    await assertCrm(ctx, 'view', 'CrmLead', leadId);
    return runInTenantContext(ctx, async (db) => {
        const lead = await readVisibleLead(db, ctx, leadId);
        const hashes = await db.crmLead.findFirst({
            where: { id: lead.id, tenantId: ctx.tenantId },
            select: { emailHash: true, phoneHash: true, companyNameKey: true, personNameKey: true },
        });
        const accounts: CrmMatchSuggestion[] = [];
        const seen = new Set<string>();

        if (lead.companyNumber && lead.companyJurisdiction) {
            const exact = await db.crmIdentifier.findMany({
                where: {
                    tenantId: ctx.tenantId,
                    kind: 'COMPANY_NUMBER',
                    jurisdiction: lead.companyJurisdiction,
                    value: lead.companyNumber,
                    verified: true,
                    account: visibleRecordWhere(ctx),
                },
                select: { account: { select: { id: true, name: true } } },
                take: CRM_SUGGESTIONS_MAX,
            });
            for (const e of exact) {
                seen.add(e.account.id);
                accounts.push({ id: e.account.id, name: e.account.name, basis: 'VERIFIED_COMPANY_NUMBER' });
            }
        }

        const companyTokens = searchTokens(hashes?.companyNameKey ?? '');
        if (lead.companyName && companyTokens.length > 0) {
            const candidates = await db.crmAccount.findMany({
                where: {
                    tenantId: ctx.tenantId,
                    AND: [visibleRecordWhere(ctx), { OR: companyTokens.map((t) => ({ nameKey: { contains: escapeLike(t) } })) }],
                },
                select: { id: true, name: true },
                orderBy: { id: 'asc' },
                take: SIMILARITY_CANDIDATES,
            });
            for (const s of bySimilarity(lead.companyName, candidates.filter((c) => !seen.has(c.id)))) {
                accounts.push(s);
            }
        }

        const people: CrmMatchSuggestion[] = [];
        const seenPeople = new Set<string>();
        const contactTerms: Prisma.CrmPersonWhereInput[] = [];
        if (hashes?.emailHash) contactTerms.push({ emailHash: hashes.emailHash });
        if (hashes?.phoneHash) contactTerms.push({ phoneHash: hashes.phoneHash });
        if (contactTerms.length > 0) {
            const same = await db.crmPerson.findMany({
                where: { tenantId: ctx.tenantId, AND: [visiblePersonWhere(ctx), { OR: contactTerms }] },
                select: { id: true, fullName: true, emailHash: true },
                orderBy: { id: 'asc' },
                take: CRM_SUGGESTIONS_MAX,
            });
            for (const p of same) {
                seenPeople.add(p.id);
                people.push({
                    id: p.id,
                    name: p.fullName,
                    basis: hashes?.emailHash && p.emailHash === hashes.emailHash ? 'SAME_EMAIL' : 'SAME_PHONE',
                });
            }
        }
        const personTokens = searchTokens(hashes?.personNameKey ?? '');
        if (lead.personName && personTokens.length > 0) {
            const candidates = await db.crmPerson.findMany({
                where: {
                    tenantId: ctx.tenantId,
                    AND: [visiblePersonWhere(ctx), { OR: personTokens.map((t) => ({ nameKey: { contains: escapeLike(t) } })) }],
                },
                select: { id: true, fullName: true },
                orderBy: { id: 'asc' },
                take: SIMILARITY_CANDIDATES,
            });
            const named = candidates.filter((c) => !seenPeople.has(c.id)).map((c) => ({ id: c.id, name: c.fullName }));
            for (const s of bySimilarity(lead.personName, named)) people.push(s);
        }
        return { accounts, people };
    });
}
