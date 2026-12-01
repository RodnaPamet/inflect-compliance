/**
 * EVIDENCE REQUESTS (auditor step 9, #6038; owner decisions 2026-12-01,
 * decision 10 in docs/auditor-workspace-design.md).
 *
 * The ONLY writer of `AuditEvidenceRequest`, its two participant tables, its
 * evidence links and its per-audit sequence
 * (`tests/guards/audit-evidence-request-single-write-seam.test.ts`).
 *
 *   • A request is numbered per audit, R-1, R-2…, and moves DRAFT → OPEN →
 *     SUBMITTED → ACCEPTED, with RETURNED and CANCELLED; an ACCEPTED request
 *     can be reopened. The rules are `src/lib/audit-evidence-requests/rules.ts`.
 *   • Every step is a compare-and-set on the status it read: two people acting
 *     at once cannot both win.
 *   • Requesters (one to five) are on the audit fieldwork floor; requestees
 *     (one to five once it is open) hold `evidence.upload`; nobody is on both
 *     sides. The database holds the counts and the sides again.
 *   • A draft is seen only by fieldwork holders and tells nobody.
 *   • Opening one or many requests can email the requestees: one email per
 *     person per act, listing every request the act opened for them. The
 *     description, response note and return reason are encrypted at rest and
 *     never appear in an email, a notification or an audit row.
 *   • Linking evidence never writes the evidence row.
 *   • A completed or cancelled audit's requests are read-only.
 */
import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';

import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { logger } from '@/lib/observability/logger';
import { computePermissions } from '@/lib/tenant-context';
import { permissionsForMembership } from '@/lib/permissions';
import { isAuditReadOnly } from '@/lib/audit-lifecycle';
import { mayDoAuditFieldwork } from '@/lib/audit-fieldwork';
import {
    evidenceRequestLabel,
    maySeeEvidenceRequest,
    TRANSITION_RULES,
    offeredActions,
    peopleRefusal,
    type EvidenceRequestFacts,
    type EvidenceRequestStatus,
    type EvidenceRequestTransition,
    type OfferedActions,
} from '@/lib/audit-evidence-requests/rules';
import {
    assertCanCreateEvidenceRequest,
    assertCanEditEvidenceRequest,
    assertCanLinkEvidence,
    assertCanReadEvidenceRequests,
    assertCanTransitionEvidenceRequest,
} from '../policies/audit-evidence-request.policies';
import { enqueueEmail } from '../notifications/enqueue';
import { logEvent } from '../events/audit';
import type { RequestContext } from '../types';

/** At most this many requests are read in one list; one more says it was cut. */
export const EVIDENCE_REQUEST_READ_CAP = 500;
/** At most this many evidence items are linked to one request. */
export const EVIDENCE_REQUEST_LINK_CAP = 100;
/** At most this many requests are opened in one act. */
export const EVIDENCE_REQUEST_OPEN_BATCH = 500;

const requestSelect = {
    id: true,
    auditId: true,
    number: true,
    title: true,
    description: true,
    controlId: true,
    auditChecklistItemId: true,
    dueDate: true,
    status: true,
    createdByUserId: true,
    createdAt: true,
    updatedAt: true,
    openedAt: true,
    submittedAt: true,
    submittedByUserId: true,
    responseNote: true,
    decidedAt: true,
    decidedByUserId: true,
    returnReason: true,
    cancelledAt: true,
    audit: { select: { title: true, status: true } },
    control: { select: { id: true, code: true, name: true } },
    auditChecklistItem: { select: { id: true, prompt: true } },
    requesters: { select: { userId: true }, orderBy: { createdAt: 'asc' } },
    requestees: { select: { userId: true }, orderBy: { createdAt: 'asc' } },
    evidenceLinks: {
        select: { evidenceId: true, evidence: { select: { title: true } } },
        orderBy: { createdAt: 'asc' },
        take: EVIDENCE_REQUEST_LINK_CAP,
    },
} satisfies Prisma.AuditEvidenceRequestSelect;

type RequestRow = Prisma.AuditEvidenceRequestGetPayload<{ select: typeof requestSelect }>;

export interface EvidenceRequestView {
    id: string;
    auditId: string;
    auditTitle: string;
    number: number;
    label: string;
    title: string;
    description: string | null;
    control: { id: string; code: string | null; name: string } | null;
    checklistItem: { id: string; prompt: string } | null;
    dueDate: string | null;
    overdue: boolean;
    status: EvidenceRequestStatus;
    requesters: Array<{ id: string; name: string | null }>;
    requestees: Array<{ id: string; name: string | null }>;
    evidence: Array<{ id: string; title: string }>;
    createdByUserId: string;
    createdAt: string;
    openedAt: string | null;
    submittedAt: string | null;
    submittedByUserId: string | null;
    responseNote: string | null;
    decidedAt: string | null;
    decidedByUserId: string | null;
    returnReason: string | null;
    cancelledAt: string | null;
    actions: OfferedActions;
}

function factsOf(row: RequestRow): EvidenceRequestFacts {
    return {
        status: row.status as EvidenceRequestStatus,
        requesterIds: row.requesters.map((p) => p.userId),
        requesteeIds: row.requestees.map((p) => p.userId),
        submittedByUserId: row.submittedByUserId,
        auditReadOnly: isAuditReadOnly(row.audit.status),
    };
}

/** Open, returned or submitted past its due date, read as the UTC day. */
function isOverdue(row: Pick<RequestRow, 'dueDate' | 'status'>, now: Date): boolean {
    if (!row.dueDate) return false;
    if (row.status !== 'OPEN' && row.status !== 'RETURNED') return false;
    return row.dueDate.getTime() < Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
}

type NameMap = ReadonlyMap<string, string | null>;

/**
 * The names of the people on these requests, in one read. Every id comes from
 * this tenant's own participant rows, which were written only for its members.
 */
async function namesFor(db: PrismaTx, rows: readonly RequestRow[]): Promise<NameMap> {
    const ids = [...new Set(rows.flatMap((r) => [...r.requesters, ...r.requestees].map((p) => p.userId)))];
    if (ids.length === 0) return new Map();
    const users = await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true }, take: ids.length });
    return new Map(users.map((u) => [u.id, u.name]));
}

function toView(ctx: RequestContext, row: RequestRow, names: NameMap, now = new Date()): EvidenceRequestView {
    const iso = (d: Date | null) => (d ? d.toISOString() : null);
    return {
        id: row.id,
        auditId: row.auditId,
        auditTitle: row.audit.title,
        number: row.number,
        label: evidenceRequestLabel(row.number),
        title: row.title,
        description: row.description,
        control: row.control ? { id: row.control.id, code: row.control.code, name: row.control.name } : null,
        checklistItem: row.auditChecklistItem
            ? { id: row.auditChecklistItem.id, prompt: row.auditChecklistItem.prompt }
            : null,
        dueDate: iso(row.dueDate),
        overdue: isOverdue(row, now),
        status: row.status as EvidenceRequestStatus,
        requesters: row.requesters.map((p) => ({ id: p.userId, name: names.get(p.userId) ?? null })),
        requestees: row.requestees.map((p) => ({ id: p.userId, name: names.get(p.userId) ?? null })),
        evidence: row.evidenceLinks.map((l) => ({ id: l.evidenceId, title: l.evidence.title })),
        createdByUserId: row.createdByUserId,
        createdAt: row.createdAt.toISOString(),
        openedAt: iso(row.openedAt),
        submittedAt: iso(row.submittedAt),
        submittedByUserId: row.submittedByUserId,
        responseNote: row.responseNote,
        decidedAt: iso(row.decidedAt),
        decidedByUserId: row.decidedByUserId,
        returnReason: row.returnReason,
        cancelledAt: iso(row.cancelledAt),
        actions: offeredActions(
            { userId: ctx.userId, permissions: ctx.permissions, appPermissions: ctx.appPermissions },
            factsOf(row),
        ),
    };
}

function viewer(ctx: RequestContext) {
    return { userId: ctx.userId, permissions: ctx.permissions, appPermissions: ctx.appPermissions };
}

function cleanText(text: string | null | undefined): string | null {
    if (text === undefined || text === null) return null;
    const clean = sanitizePlainText(text).trim();
    return clean.length > 0 ? clean : null;
}

function cleanTitle(title: string): string {
    const clean = sanitizePlainText(title).trim();
    if (!clean) throw badRequest('An evidence request needs a title.', { reason: 'TITLE_REQUIRED' });
    return clean;
}

async function viewOf(db: PrismaTx, ctx: RequestContext, row: RequestRow): Promise<EvidenceRequestView> {
    return toView(ctx, row, await namesFor(db, [row]));
}

async function loadRequest(db: PrismaTx, ctx: RequestContext, requestId: string): Promise<RequestRow> {
    const row = await db.auditEvidenceRequest.findFirst({
        where: { id: requestId, tenantId: ctx.tenantId, audit: { deletedAt: null } },
        select: requestSelect,
    });
    // A draft a viewer may not see reads as missing, not as forbidden.
    if (!row || !maySeeEvidenceRequest(viewer(ctx), row.status as EvidenceRequestStatus)) {
        throw notFound('Evidence request not found');
    }
    return row;
}

// ─── Reading ────────────────────────────────────────────────────────

export interface EvidenceRequestListFilters {
    auditId?: string;
    status?: EvidenceRequestStatus;
    /** Requests the caller is a requester or a requestee on. */
    mine?: 'REQUESTER' | 'REQUESTEE';
    overdue?: boolean;
}

export async function listEvidenceRequests(
    ctx: RequestContext,
    filters: EvidenceRequestListFilters,
): Promise<{ requests: EvidenceRequestView[]; truncated: boolean }> {
    assertCanReadEvidenceRequests(ctx);
    const seeDrafts = mayDoAuditFieldwork(ctx);
    const now = new Date();
    const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const where: Prisma.AuditEvidenceRequestWhereInput = {
        tenantId: ctx.tenantId,
        audit: { deletedAt: null },
        ...(filters.auditId ? { auditId: filters.auditId } : {}),
        ...(filters.status ? { status: filters.status } : {}),
        ...(!seeDrafts ? { NOT: { status: 'DRAFT' } } : {}),
        ...(filters.mine === 'REQUESTER' ? { requesters: { some: { userId: ctx.userId } } } : {}),
        ...(filters.mine === 'REQUESTEE' ? { requestees: { some: { userId: ctx.userId } } } : {}),
        ...(filters.overdue
            ? { dueDate: { lt: today }, status: { in: ['OPEN', 'RETURNED'] } }
            : {}),
    };
    if (filters.status === 'DRAFT' && !seeDrafts) return { requests: [], truncated: false };
    return runInTenantContext(ctx, async (db) => {
        const rows = await db.auditEvidenceRequest.findMany({
            where,
            select: requestSelect,
            orderBy: [{ auditId: 'asc' }, { number: 'asc' }],
            take: EVIDENCE_REQUEST_READ_CAP + 1,
        });
        const truncated = rows.length > EVIDENCE_REQUEST_READ_CAP;
        const kept = rows.slice(0, EVIDENCE_REQUEST_READ_CAP);
        const names = await namesFor(db, kept);
        return { requests: kept.map((r) => toView(ctx, r, names, now)), truncated };
    });
}

export async function getEvidenceRequest(ctx: RequestContext, requestId: string): Promise<EvidenceRequestView> {
    assertCanReadEvidenceRequests(ctx);
    return runInTenantContext(ctx, async (db) => viewOf(db, ctx, await loadRequest(db, ctx, requestId)));
}

// ─── People ─────────────────────────────────────────────────────────

interface Eligibility {
    requester: ReadonlySet<string>;
    requestee: ReadonlySet<string>;
}

/**
 * Who among `userIds` may stand on each side, from their own permissions: a
 * requester is an ACTIVE member on the audit fieldwork floor, a requestee an
 * ACTIVE member holding `evidence.upload`. One read for any number of people.
 */
async function readEligibility(db: PrismaTx, ctx: RequestContext, userIds: readonly string[]): Promise<Eligibility> {
    const ids = [...new Set(userIds)];
    if (ids.length === 0) return { requester: new Set(), requestee: new Set() };
    const memberships = await db.tenantMembership.findMany({
        where: { tenantId: ctx.tenantId, userId: { in: ids }, status: 'ACTIVE' },
        select: { userId: true, role: true, customRole: { select: { baseRole: true, permissionsJson: true } } },
        take: ids.length,
    });
    const requester = new Set<string>();
    const requestee = new Set<string>();
    for (const m of memberships) {
        const appPermissions = permissionsForMembership(m);
        if (mayDoAuditFieldwork({ permissions: computePermissions(m.customRole?.baseRole ?? m.role), appPermissions })) {
            requester.add(m.userId);
        }
        if (appPermissions.evidence.upload === true) requestee.add(m.userId);
    }
    return { requester, requestee };
}

/** The people on a request, judged against `eligibility`. Throws on the first problem. */
function assertPeopleFit(
    eligibility: Eligibility,
    requesterIds: readonly string[],
    requesteeIds: readonly string[],
    status: EvidenceRequestStatus,
): void {
    const refusal = peopleRefusal(requesterIds, requesteeIds, status);
    if (refusal === 'NO_REQUESTEE') {
        throw badRequest('Name at least one person to answer the request before opening it.', { reason: refusal });
    }
    if (refusal === 'TOO_MANY_REQUESTERS') {
        throw badRequest('An evidence request can have at most five requesters.', { reason: refusal });
    }
    if (refusal === 'TOO_MANY_REQUESTEES') {
        throw badRequest('An evidence request can be sent to at most five people.', { reason: refusal });
    }
    if (refusal === 'ON_BOTH_SIDES') {
        throw badRequest('Nobody can be both a requester and someone the request is sent to.', { reason: refusal });
    }
    if (requesterIds.some((id) => !eligibility.requester.has(id))) {
        throw badRequest('Every requester must be an active member who does audit fieldwork.', {
            reason: 'REQUESTER_NOT_ELIGIBLE',
        });
    }
    if (requesteeIds.some((id) => !eligibility.requestee.has(id))) {
        throw badRequest('Every person a request is sent to must be an active member who can upload evidence.', {
            reason: 'REQUESTEE_NOT_ELIGIBLE',
        });
    }
}

async function assertPeople(
    db: PrismaTx,
    ctx: RequestContext,
    requesterIds: readonly string[],
    requesteeIds: readonly string[],
    status: EvidenceRequestStatus,
): Promise<void> {
    assertPeopleFit(await readEligibility(db, ctx, [...requesterIds, ...requesteeIds]), requesterIds, requesteeIds, status);
}

async function replacePeople(
    db: PrismaTx,
    ctx: RequestContext,
    requestId: string,
    requesterIds: readonly string[],
    requesteeIds: readonly string[],
): Promise<void> {
    // Removals first, so a person moving sides never sits on both for the trigger.
    await db.auditEvidenceRequestRequester.deleteMany({
        where: { tenantId: ctx.tenantId, requestId, userId: { notIn: [...requesterIds] } },
    });
    await db.auditEvidenceRequestRequestee.deleteMany({
        where: { tenantId: ctx.tenantId, requestId, userId: { notIn: [...requesteeIds] } },
    });
    if (requesterIds.length > 0) {
        await db.auditEvidenceRequestRequester.createMany({
            data: requesterIds.map((userId) => ({ tenantId: ctx.tenantId, requestId, userId })),
            skipDuplicates: true,
        });
    }
    if (requesteeIds.length > 0) {
        await db.auditEvidenceRequestRequestee.createMany({
            data: requesteeIds.map((userId) => ({ tenantId: ctx.tenantId, requestId, userId })),
            skipDuplicates: true,
        });
    }
}

// ─── Creating ───────────────────────────────────────────────────────

export interface CreateEvidenceRequestInput {
    auditId: string;
    title: string;
    description?: string | null;
    controlId?: string | null;
    auditChecklistItemId?: string | null;
    dueDate?: string | null;
    /** The creator is always a requester; these are the others. */
    requesterIds?: string[];
    requesteeIds?: string[];
    /** Open it now rather than keep it as a draft. */
    open?: boolean;
    /** When opening: email the people it is sent to. */
    notifyByEmail?: boolean;
}

async function assertAuditWritable(db: PrismaTx, ctx: RequestContext, auditId: string) {
    const audit = await db.audit.findFirst({
        where: { id: auditId, tenantId: ctx.tenantId, deletedAt: null },
        select: { id: true, title: true, status: true },
    });
    if (!audit) throw notFound('Audit not found');
    if (isAuditReadOnly(audit.status)) {
        throw new ConflictError('This audit is completed or cancelled, so its evidence requests can no longer change.', {
            reason: 'AUDIT_READ_ONLY',
        });
    }
    return audit;
}

async function assertPointers(
    db: PrismaTx,
    ctx: RequestContext,
    auditId: string,
    controlId: string | null | undefined,
    checklistItemId: string | null | undefined,
): Promise<void> {
    if (controlId) {
        const control = await db.control.findFirst({
            where: { id: controlId, tenantId: ctx.tenantId, deletedAt: null },
            select: { id: true },
        });
        if (!control) throw notFound('Control not found');
    }
    if (checklistItemId) {
        const item = await db.auditChecklistItem.findFirst({
            where: { id: checklistItemId, tenantId: ctx.tenantId, auditId },
            select: { id: true },
        });
        if (!item) throw notFound('Checklist item not found');
    }
}

function parseDue(dueDate: string | null | undefined): Date | null {
    if (!dueDate) return null;
    const d = new Date(dueDate);
    if (Number.isNaN(d.getTime())) throw badRequest('The due date is not a valid date.', { reason: 'DUE_DATE_INVALID' });
    return d;
}

/** Inside a transaction: create one request and return its id. Used by create and by import. */
export async function createEvidenceRequestInTx(
    db: PrismaTx,
    ctx: RequestContext,
    input: CreateEvidenceRequestInput,
): Promise<string> {
    const status: EvidenceRequestStatus = input.open ? 'OPEN' : 'DRAFT';
    const requesterIds = [...new Set([ctx.userId, ...(input.requesterIds ?? [])])];
    const requesteeIds = [...new Set(input.requesteeIds ?? [])];
    await assertPeople(db, ctx, requesterIds, requesteeIds, status);
    await assertPointers(db, ctx, input.auditId, input.controlId, input.auditChecklistItemId);

    const seq = await db.auditEvidenceRequestSequence.upsert({
        where: { tenantId_auditId: { tenantId: ctx.tenantId, auditId: input.auditId } },
        create: { tenantId: ctx.tenantId, auditId: input.auditId, lastValue: 1 },
        update: { lastValue: { increment: 1 } },
    });
    const now = new Date();
    const row = await db.auditEvidenceRequest.create({
        data: {
            tenantId: ctx.tenantId,
            auditId: input.auditId,
            number: seq.lastValue,
            title: cleanTitle(input.title),
            description: cleanText(input.description),
            controlId: input.controlId ?? null,
            auditChecklistItemId: input.auditChecklistItemId ?? null,
            dueDate: parseDue(input.dueDate),
            status,
            createdByUserId: ctx.userId,
            ...(status === 'OPEN' ? { openedAt: now, openedByUserId: ctx.userId } : {}),
        },
        select: { id: true, number: true },
    });
    await replacePeople(db, ctx, row.id, requesterIds, requesteeIds);
    await logEvent(db, ctx, {
        action: 'EVIDENCE_REQUEST_CREATED',
        entityType: 'AuditEvidenceRequest',
        entityId: row.id,
        details: `Evidence request ${evidenceRequestLabel(row.number)} created`,
        detailsJson: {
            category: 'custom',
            event: 'evidence_request_created',
            auditId: input.auditId,
            number: row.number,
            status,
            requesterCount: requesterIds.length,
            requesteeCount: requesteeIds.length,
        },
    });
    return row.id;
}

export async function createEvidenceRequest(
    ctx: RequestContext,
    input: CreateEvidenceRequestInput,
): Promise<EvidenceRequestView> {
    await assertCanCreateEvidenceRequest(ctx, input.auditId);
    const view = await runInTenantContext(ctx, async (db) => {
        await assertAuditWritable(db, ctx, input.auditId);
        const id = await createEvidenceRequestInTx(db, ctx, input);
        return viewOf(db, ctx, await loadRequest(db, ctx, id));
    });
    if (input.open && input.notifyByEmail) await emailOpenedRequests(ctx, [view.id]);
    return view;
}

// ─── Editing ────────────────────────────────────────────────────────

export interface UpdateEvidenceRequestInput {
    title?: string;
    description?: string | null;
    controlId?: string | null;
    auditChecklistItemId?: string | null;
    dueDate?: string | null;
    requesterIds?: string[];
    requesteeIds?: string[];
}

export async function updateEvidenceRequest(
    ctx: RequestContext,
    requestId: string,
    input: UpdateEvidenceRequestInput,
): Promise<EvidenceRequestView> {
    assertCanReadEvidenceRequests(ctx);
    return runInTenantContext(ctx, async (db) => {
        const row = await loadRequest(db, ctx, requestId);
        await assertCanEditEvidenceRequest(ctx, requestId, factsOf(row));
        await assertPointers(db, ctx, row.auditId, input.controlId, input.auditChecklistItemId);

        const peopleChanged = input.requesterIds !== undefined || input.requesteeIds !== undefined;
        const requesterIds = input.requesterIds !== undefined
            ? [...new Set(input.requesterIds)]
            : row.requesters.map((p) => p.userId);
        const requesteeIds = input.requesteeIds !== undefined
            ? [...new Set(input.requesteeIds)]
            : row.requestees.map((p) => p.userId);
        if (peopleChanged) {
            if (requesterIds.length === 0) {
                throw badRequest('An evidence request needs at least one requester.', { reason: 'NO_REQUESTER' });
            }
            await assertPeople(db, ctx, requesterIds, requesteeIds, row.status as EvidenceRequestStatus);
        }

        const data: Prisma.AuditEvidenceRequestUpdateManyMutationInput & {
            controlId?: string | null;
            auditChecklistItemId?: string | null;
        } = {};
        if (input.title !== undefined) data.title = cleanTitle(input.title);
        if (input.description !== undefined) data.description = cleanText(input.description);
        if (input.dueDate !== undefined) data.dueDate = parseDue(input.dueDate);
        if (input.controlId !== undefined) data.controlId = input.controlId;
        if (input.auditChecklistItemId !== undefined) data.auditChecklistItemId = input.auditChecklistItemId;

        const changed = await db.auditEvidenceRequest.updateMany({
            where: { id: requestId, tenantId: ctx.tenantId, status: row.status },
            data,
        });
        if (changed.count !== 1) throwChanged();
        if (peopleChanged) await replacePeople(db, ctx, requestId, requesterIds, requesteeIds);

        await logEvent(db, ctx, {
            action: 'EVIDENCE_REQUEST_UPDATED',
            entityType: 'AuditEvidenceRequest',
            entityId: requestId,
            details: `Evidence request ${evidenceRequestLabel(row.number)} updated`,
            detailsJson: {
                category: 'custom',
                event: 'evidence_request_updated',
                auditId: row.auditId,
                changedFields: [...Object.keys(data), ...(peopleChanged ? ['people'] : [])].sort(),
            },
        });
        return viewOf(db, ctx, await loadRequest(db, ctx, requestId));
    });
}

function throwChanged(): never {
    throw new ConflictError('This evidence request changed while you were working on it. Reload it and try again.', {
        reason: 'EVIDENCE_REQUEST_CHANGED',
    });
}

// ─── Opening ────────────────────────────────────────────────────────

/**
 * Open one or many drafts. Each must be the caller's to open, name at least
 * one person to answer it, and still be a draft when written. All or none.
 */
export async function openEvidenceRequests(
    ctx: RequestContext,
    input: { requestIds: string[]; notifyByEmail: boolean },
): Promise<{ opened: EvidenceRequestView[] }> {
    assertCanReadEvidenceRequests(ctx);
    const ids = [...new Set(input.requestIds)];
    if (ids.length === 0) throw badRequest('Choose at least one evidence request to open.', { reason: 'NOTHING_TO_OPEN' });
    if (ids.length > EVIDENCE_REQUEST_OPEN_BATCH) {
        throw badRequest('At most 500 evidence requests can be opened at once.', { reason: 'TOO_MANY_TO_OPEN' });
    }
    const opened = await runInTenantContext(ctx, async (db) => {
        const rows = await db.auditEvidenceRequest.findMany({
            where: { id: { in: ids }, tenantId: ctx.tenantId, audit: { deletedAt: null } },
            select: requestSelect,
            take: ids.length,
        });
        const visible = rows.filter((r) => maySeeEvidenceRequest(viewer(ctx), r.status as EvidenceRequestStatus));
        if (visible.length !== ids.length) throw notFound('Evidence request not found');
        // One act opens requests of one audit, so each person gets one email for it.
        if (new Set(visible.map((r) => r.auditId)).size > 1) {
            throw badRequest('Open the requests of one audit at a time.', { reason: 'MIXED_AUDITS' });
        }
        const eligibility = await readEligibility(
            db,
            ctx,
            visible.flatMap((r) => [...r.requesters, ...r.requestees].map((p) => p.userId)),
        );
        // Every check before any write: the act is all or nothing.
        for (const row of visible) {
            await assertCanTransitionEvidenceRequest(ctx, row.id, factsOf(row), 'OPEN');
            assertPeopleFit(
                eligibility,
                row.requesters.map((p) => p.userId),
                row.requestees.map((p) => p.userId),
                'OPEN',
            );
        }
        const now = new Date();
        for (const row of visible) {
            const changed = await db.auditEvidenceRequest.updateMany({
                where: { id: row.id, tenantId: ctx.tenantId, status: 'DRAFT' },
                data: { status: 'OPEN', openedAt: now, openedByUserId: ctx.userId },
            });
            if (changed.count !== 1) throwChanged();
            await logTransition(db, ctx, row, 'OPEN', { notifyByEmail: input.notifyByEmail });
        }
        const after = await db.auditEvidenceRequest.findMany({
            where: { id: { in: ids }, tenantId: ctx.tenantId },
            select: requestSelect,
            orderBy: { number: 'asc' },
            take: ids.length,
        });
        const names = await namesFor(db, after);
        return after.map((r) => toView(ctx, r, names));
    });
    if (input.notifyByEmail) await emailOpenedRequests(ctx, opened.map((v) => v.id));
    return { opened };
}

// ─── Moving ─────────────────────────────────────────────────────────

export interface TransitionInput {
    transition: Exclude<EvidenceRequestTransition, 'OPEN'>;
    /** RETURN and REOPEN: why. */
    reason?: string | null;
    /** SUBMIT: the client's note on what they provided. */
    responseNote?: string | null;
}

export async function transitionEvidenceRequest(
    ctx: RequestContext,
    requestId: string,
    input: TransitionInput,
): Promise<EvidenceRequestView> {
    assertCanReadEvidenceRequests(ctx);
    return runInTenantContext(ctx, async (db) => {
        const row = await loadRequest(db, ctx, requestId);
        const reason = cleanText(input.reason);
        await assertCanTransitionEvidenceRequest(ctx, requestId, factsOf(row), input.transition, reason);
        const now = new Date();
        let data: Prisma.AuditEvidenceRequestUpdateManyMutationInput;
        switch (input.transition) {
            case 'SUBMIT': {
                const note = cleanText(input.responseNote);
                if (row.evidenceLinks.length === 0 && !note) {
                    throw badRequest('Link evidence or add a note before submitting.', { reason: 'NOTHING_SUBMITTED' });
                }
                data = { status: 'SUBMITTED', submittedAt: now, submittedByUserId: ctx.userId, responseNote: note };
                break;
            }
            case 'ACCEPT':
                data = { status: 'ACCEPTED', decidedAt: now, decidedByUserId: ctx.userId };
                break;
            case 'RETURN':
            case 'REOPEN':
                data = { status: 'RETURNED', decidedAt: now, decidedByUserId: ctx.userId, returnReason: reason };
                break;
            case 'CANCEL':
                data = { status: 'CANCELLED', cancelledAt: now, cancelledByUserId: ctx.userId };
                break;
        }
        const changed = await db.auditEvidenceRequest.updateMany({
            where: {
                id: requestId,
                tenantId: ctx.tenantId,
                status: row.status,
                // ACCEPT re-asserts the submitter in the claim, so a re-submission
                // in between cannot turn an acceptance into accepting your own.
                ...(input.transition === 'ACCEPT' ? { submittedByUserId: { not: ctx.userId } } : {}),
            },
            data,
        });
        if (changed.count !== 1) throwChanged();
        await logTransition(db, ctx, row, input.transition, {});
        return viewOf(db, ctx, await loadRequest(db, ctx, requestId));
    });
}

const TRANSITION_ACTION: Record<EvidenceRequestTransition, string> = {
    OPEN: 'EVIDENCE_REQUEST_OPENED',
    SUBMIT: 'EVIDENCE_REQUEST_SUBMITTED',
    ACCEPT: 'EVIDENCE_REQUEST_ACCEPTED',
    RETURN: 'EVIDENCE_REQUEST_RETURNED',
    REOPEN: 'EVIDENCE_REQUEST_REOPENED',
    CANCEL: 'EVIDENCE_REQUEST_CANCELLED',
};

async function logTransition(
    db: PrismaTx,
    ctx: RequestContext,
    row: RequestRow,
    transition: EvidenceRequestTransition,
    extra: Record<string, unknown>,
): Promise<void> {
    await logEvent(db, ctx, {
        action: TRANSITION_ACTION[transition],
        entityType: 'AuditEvidenceRequest',
        entityId: row.id,
        details: `Evidence request ${evidenceRequestLabel(row.number)}: ${transition.toLowerCase()}`,
        detailsJson: {
            category: 'status_change',
            event: `evidence_request_${transition.toLowerCase()}`,
            auditId: row.auditId,
            number: row.number,
            fromStatus: row.status,
            toStatus: TRANSITION_RULES[transition].to,
            ...extra,
        },
    });
}

// ─── Evidence ───────────────────────────────────────────────────────

export async function linkEvidenceToRequest(
    ctx: RequestContext,
    requestId: string,
    evidenceId: string,
): Promise<EvidenceRequestView> {
    assertCanReadEvidenceRequests(ctx);
    return runInTenantContext(ctx, async (db) => {
        const row = await loadRequest(db, ctx, requestId);
        await assertCanLinkEvidence(ctx, requestId, factsOf(row));
        const evidence = await db.evidence.findFirst({
            where: { id: evidenceId, tenantId: ctx.tenantId, deletedAt: null },
            select: { id: true },
        });
        if (!evidence) throw notFound('Evidence not found');
        const count = await db.auditEvidenceRequestEvidence.count({ where: { tenantId: ctx.tenantId, requestId } });
        if (count >= EVIDENCE_REQUEST_LINK_CAP) {
            throw badRequest('An evidence request can have at most 100 evidence items linked.', { reason: 'TOO_MUCH_EVIDENCE' });
        }
        const created = await db.auditEvidenceRequestEvidence.createMany({
            data: [{ tenantId: ctx.tenantId, requestId, evidenceId, linkedByUserId: ctx.userId }],
            skipDuplicates: true,
        });
        if (created.count === 1) {
            await logEvent(db, ctx, {
                action: 'EVIDENCE_REQUEST_EVIDENCE_LINKED',
                entityType: 'AuditEvidenceRequest',
                entityId: requestId,
                details: `Evidence linked to ${evidenceRequestLabel(row.number)}`,
                detailsJson: {
                    category: 'relationship',
                    event: 'evidence_request_evidence_linked',
                    sourceEntity: 'AuditEvidenceRequest',
                    sourceId: requestId,
                    targetEntity: 'Evidence',
                    targetId: evidenceId,
                    relation: 'answers',
                },
            });
        }
        return viewOf(db, ctx, await loadRequest(db, ctx, requestId));
    });
}

export async function unlinkEvidenceFromRequest(
    ctx: RequestContext,
    requestId: string,
    evidenceId: string,
): Promise<EvidenceRequestView> {
    assertCanReadEvidenceRequests(ctx);
    return runInTenantContext(ctx, async (db) => {
        const row = await loadRequest(db, ctx, requestId);
        await assertCanLinkEvidence(ctx, requestId, factsOf(row));
        const removed = await db.auditEvidenceRequestEvidence.deleteMany({
            where: { tenantId: ctx.tenantId, requestId, evidenceId },
        });
        if (removed.count === 0) throw notFound('Evidence is not linked to this request');
        await logEvent(db, ctx, {
            action: 'EVIDENCE_REQUEST_EVIDENCE_UNLINKED',
            entityType: 'AuditEvidenceRequest',
            entityId: requestId,
            details: `Evidence unlinked from ${evidenceRequestLabel(row.number)}`,
            detailsJson: {
                category: 'relationship',
                event: 'evidence_request_evidence_unlinked',
                sourceEntity: 'AuditEvidenceRequest',
                sourceId: requestId,
                targetEntity: 'Evidence',
                targetId: evidenceId,
                relation: 'answers',
            },
        });
        return viewOf(db, ctx, await loadRequest(db, ctx, requestId));
    });
}

// ─── Email on opening ───────────────────────────────────────────────

/**
 * One email per requestee per act, listing every request the act opened for
 * them (an act opens requests of one audit). Addresses are resolved through an ACTIVE membership
 * of this tenant. A failure is logged and never undoes the opening.
 */
export async function emailOpenedRequests(ctx: RequestContext, requestIds: readonly string[]): Promise<void> {
    if (!ctx.tenantSlug || requestIds.length === 0) return;
    try {
        await runInTenantContext(ctx, async (db) => {
            const rows = await db.auditEvidenceRequest.findMany({
                where: { tenantId: ctx.tenantId, id: { in: [...requestIds] }, status: 'OPEN' },
                select: {
                    id: true,
                    number: true,
                    title: true,
                    dueDate: true,
                    auditId: true,
                    audit: { select: { title: true } },
                    requestees: { select: { userId: true } },
                },
                orderBy: [{ auditId: 'asc' }, { number: 'asc' }],
                take: requestIds.length,
            });
            const people = [...new Set(rows.flatMap((r) => r.requestees.map((p) => p.userId)))];
            if (people.length === 0) return;
            const memberships = await db.tenantMembership.findMany({
                where: { tenantId: ctx.tenantId, userId: { in: people }, status: 'ACTIVE' },
                select: { userId: true, user: { select: { email: true, name: true } } },
                take: people.length,
            });
            const sender = await db.user.findUnique({ where: { id: ctx.userId }, select: { name: true } });
            // One act, one id: the dedupe key keeps a retry from sending twice.
            const actId = createHash('sha256').update([...requestIds].sort().join(',')).digest('hex').slice(0, 24);
            const audit = rows[0];
            for (const m of memberships) {
                if (!m.user.email) continue;
                const theirs = rows.filter((r) => r.requestees.some((p) => p.userId === m.userId));
                if (theirs.length === 0) continue;
                // guardrail-allow: n+1 — one outbox row per person; at most five people per request
                await enqueueEmail(db, {
                    tenantId: ctx.tenantId,
                    type: 'EVIDENCE_REQUESTS_OPENED',
                    toEmail: m.user.email,
                    entityId: `${audit.auditId}:${actId}`,
                    requestId: ctx.requestId,
                    payload: {
                        recipientName: m.user.name || m.user.email,
                        requesterName: sender?.name || '',
                        auditTitle: audit.audit.title,
                        auditId: audit.auditId,
                        tenantSlug: ctx.tenantSlug!,
                        requests: theirs.map((r) => ({
                            number: r.number,
                            title: r.title,
                            dueDate: r.dueDate ? r.dueDate.toISOString() : null,
                        })),
                    },
                });
            }
        });
    } catch (err) {
        logger.warn('failed to email opened evidence requests', {
            component: 'audit-evidence-requests',
            count: requestIds.length,
            error: err instanceof Error ? err.message : String(err),
        });
    }
}
