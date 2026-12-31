/**
 * A FINDING OR A REQUEST FROM INVENTORY EXCEPTIONS (Infleqt Audit 7f, part 1): the
 * auditor ticks up to 50 lines of a test count, or rows of a calculation, and raises
 * them as one finding or asks the client about them in one draft request.
 *
 *   - One transaction for the finding or request and its links, under the audit's
 *     lock, so a refused link leaves no finding.
 *   - Each exception is read from the database and judged here; the request names it
 *     and nothing more.
 *   - Not twice: an exception that a finding (or, when asking, a request) still holds
 *     is refused, naming it. A finding in the bin or a cancelled request no longer
 *     holds it, and a finding after a request is allowed.
 *   - The audit row names ids and a count, never an item.
 *
 * Fieldwork, while the audit is planned or in progress; reading asks for `audits.view`.
 * Audit edition only.
 */
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { NOT_IN_EDITION } from '@/lib/edition/edition';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { ProposedFindingSchema } from '@/lib/schemas';
import {
    FINDING_SOURCE_KIND,
    FOLLOW_UPS_OF_AUDIT,
    FOLLOW_UP_TEXT_MAX,
    FOLLOW_UP_TITLE_MAX,
    RAISABLE_OUTCOMES,
    isRaisableLine,
    keyOf,
    type FollowUpKey,
    type FollowUpKind,
} from '@/lib/audit-inventory/follow-ups';
import type { RunProcedure } from '@/lib/audit-inventory/runs';
import { assertCanReadInventory, assertCanRecordInventory } from '../policies/audit-inventory.policies';
import { assertCanCreateFinding, assertFieldworkFindingLeavesClientFields } from '../policies/finding.policies';
import { assertCanCreateEvidenceRequest } from '../policies/audit-evidence-request.policies';
import { AuditInventoryCountRepository } from '../repositories/AuditInventoryCountRepository';
import { AuditInventoryRunRepository } from '../repositories/AuditInventoryRunRepository';
import { AuditInventoryExceptionLinkRepository, isLive, type FollowUpToAdd, type StoredFollowUp } from '../repositories/AuditInventoryExceptionLinkRepository';
import { holdCount, holdRun } from '../services/audit-inventory-hold';
import { judgeStoredLines } from '../services/audit-inventory-count-results';
import { cleanOrNull, cleanText } from '../services/audit-inventory-records';
import { logEvent } from '../events/audit';
import { createFindingInTx } from './finding';
import { createEvidenceRequestInTx } from './audit-evidence-requests';
import type { InventoryFollowUpsQuery, RaiseInventoryFollowUpInput } from '../schemas/audit-inventory.schemas';
import type { RequestContext } from '../types';

async function assertInEdition(ctx: RequestContext): Promise<void> {
    if ((await readTenantEdition({ tenantId: ctx.tenantId })) !== 'AUDIT') {
        throw forbidden(NOT_IN_EDITION, { reason: NOT_IN_EDITION });
    }
}

export interface RaisedFollowUpView {
    kind: FollowUpKind;
    findingId: string | null;
    requestId: string | null;
    /** The request's number in its audit; null for a finding. */
    requestNumber: number | null;
    /** How many exceptions it holds. */
    raised: number;
    /** Sent again after a lost answer: what the first one made. */
    replayed: boolean;
}

export interface FollowUpView {
    id: string;
    source: 'COUNT_LINE' | 'RESULT';
    countId: string | null;
    lineId: string | null;
    runId: string | null;
    outcome: string | null;
    rank: number | null;
    itemCode: string | null;
    kind: FollowUpKind;
    findingId: string | null;
    requestId: string | null;
    requestNumber: number | null;
    /** Its finding is not in the bin, its request is not cancelled. */
    live: boolean;
    createdAt: string;
}

export interface FollowUpSource {
    kind: 'COUNT' | 'RUN';
    id: string;
    number: number;
    /** Of a run. */
    procedure: RunProcedure | null;
    /** Of a count. */
    label: string | null;
}

export interface FollowUpsView {
    followUps: FollowUpView[];
    /** The counts and calculations they came from, for the way back. */
    sources: FollowUpSource[];
    /** More were raised than are listed. */
    truncated: boolean;
}

const keyOfRow = (row: StoredFollowUp): FollowUpKey =>
    row.source === 'COUNT_LINE'
        ? { source: 'COUNT_LINE', countId: row.countId!, lineId: row.countLineId! }
        : { source: 'RESULT', runId: row.runId!, outcome: row.resultOutcome!, rank: row.resultRank! };

const kindOf = (row: StoredFollowUp): FollowUpKind => (row.findingId !== null ? 'FINDING' : 'REQUEST');

const toView = (row: StoredFollowUp): FollowUpView => ({
    id: row.id,
    source: row.source as FollowUpView['source'],
    countId: row.countId,
    lineId: row.countLineId,
    runId: row.runId,
    outcome: row.resultOutcome,
    rank: row.resultRank,
    itemCode: row.itemCode,
    kind: kindOf(row),
    findingId: row.findingId,
    requestId: row.requestId,
    requestNumber: row.request?.number ?? null,
    live: isLive(row),
    createdAt: row.createdAt.toISOString(),
});

interface Exceptions {
    auditId: string;
    rows: FollowUpToAdd[];
    assertOpen: () => void;
}

/** The exceptions named, read and judged here; one that is not there, or is no exception, is refused. */
async function readExceptions(db: PrismaTx, ctx: RequestContext, input: RaiseInventoryFollowUpInput): Promise<Exceptions> {
    if (input.source === 'COUNT_LINE') {
        const { count, assertOpen } = await holdCount(db, ctx, input.countId);
        const asked = new Set(input.lineIds);
        if (asked.size !== input.lineIds.length) throw badRequest('A line is named twice.', { reason: 'NAMED_TWICE' });
        const lines = (await AuditInventoryCountRepository.lines(db, ctx, count.id)).filter(({ id }) => asked.has(id));
        if (lines.length !== asked.size) throw notFound('Line not found');
        const judged = await judgeStoredLines(db, ctx, [count], lines);
        if (judged.some(({ result }) => !isRaisableLine(result))) {
            throw new ConflictError('A line shows no difference, so there is nothing to raise about it.', { reason: 'NOT_AN_EXCEPTION' });
        }
        return {
            auditId: count.auditId,
            assertOpen,
            rows: lines.map((line) => ({ auditId: count.auditId, key: { source: 'COUNT_LINE', countId: count.id, lineId: line.id }, itemCode: line.itemCode })),
        };
    }
    const { run, assertOpen } = await holdRun(db, ctx, input.runId);
    if (new Set(input.rows.map(({ outcome, rank }) => `${outcome}:${rank}`)).size !== input.rows.length) {
        throw badRequest('An item is named twice.', { reason: 'NAMED_TWICE' });
    }
    const found = await AuditInventoryRunRepository.resultsOf(db, ctx, run.id, input.rows);
    if (found.length !== input.rows.length) throw notFound('Item not found');
    const raisable = RAISABLE_OUTCOMES[run.procedure as RunProcedure] ?? [];
    if (found.some(({ outcome }) => !raisable.includes(outcome))) {
        throw new ConflictError('An item is not one of what the calculation found, so there is nothing to raise about it.', { reason: 'NOT_AN_EXCEPTION' });
    }
    return {
        auditId: run.auditId,
        assertOpen,
        rows: found.map((row) => ({ auditId: run.auditId, key: { source: 'RESULT', runId: run.id, outcome: row.outcome, rank: row.rank }, itemCode: row.itemCode })),
    };
}

/** A repeat of an act: the same exceptions and the same person, or a key used for something else. */
function replayOf(before: readonly StoredFollowUp[], rows: readonly FollowUpToAdd[], input: RaiseInventoryFollowUpInput, ctx: RequestContext): RaisedFollowUpView {
    const sent = new Set(rows.map(({ key }) => keyOf(key)));
    const same =
        before.length === rows.length &&
        before.every((row) => row.createdByUserId === ctx.userId && kindOf(row) === input.kind && sent.has(keyOf(keyOfRow(row))));
    if (!same) throw new ConflictError('This was already used to record something else.', { reason: 'COMMAND_KEY_REUSED' });
    const first = before[0]!;
    return { kind: kindOf(first), findingId: first.findingId, requestId: first.requestId, requestNumber: first.request?.number ?? null, raised: before.length, replayed: true };
}

/** Raise up to 50 exceptions of one count or one calculation as one finding, or ask the client about them in one draft request. */
export async function raiseInventoryFollowUp(ctx: RequestContext, input: RaiseInventoryFollowUpInput): Promise<RaisedFollowUpView> {
    assertCanRecordInventory(ctx);
    if (input.kind === 'FINDING') {
        assertCanCreateFinding(ctx);
        // Nothing of the client's is set from here: no assignee, owner, due date, cause or action.
        assertFieldworkFindingLeavesClientFields(ctx, {});
    } else {
        await assertCanCreateEvidenceRequest(ctx, input.source === 'COUNT_LINE' ? input.countId : input.runId);
    }
    await assertInEdition(ctx);
    const title = cleanOrNull(input.title, FOLLOW_UP_TITLE_MAX);
    if (title === null) throw badRequest('Give it a title.', { reason: 'TITLE_NEEDED' });
    const description = cleanText(input.description, FOLLOW_UP_TEXT_MAX);

    return runInTenantContext(ctx, async (db) => {
        const { auditId, rows, assertOpen } = await readExceptions(db, ctx, input);
        await AuditInventoryCountRepository.waitTurn(db, ctx, `command:${input.commandKey}`);
        // In one order, so two acts on the same exceptions wait for each other and never deadlock.
        for (const key of [...new Set(rows.map(({ key }) => keyOf(key)))].sort()) {
            await AuditInventoryCountRepository.waitTurn(db, ctx, `follow-up:${key}`);
        }
        const before = await AuditInventoryExceptionLinkRepository.ofCommand(db, ctx, input.commandKey);
        if (before.length > 0) return replayOf(before, rows, input, ctx);
        assertOpen();

        const holding = (await AuditInventoryExceptionLinkRepository.ofKeys(db, ctx, rows.map(({ key }) => key))).filter((row) => isLive(row) && kindOf(row) === input.kind);
        if (holding.length > 0) {
            const first = holding[0]!;
            throw new ConflictError(
                input.kind === 'FINDING' ? 'A finding was already raised about some of these.' : 'The client was already asked about some of these.',
                { reason: 'ALREADY_RAISED', findingId: first.findingId, requestId: first.requestId, requestNumber: first.request?.number ?? null, held: holding.length },
            );
        }

        let target: { findingId: string } | { requestId: string };
        let requestNumber: number | null = null;
        if (input.kind === 'FINDING') {
            const finding = await createFindingInTx(
                db,
                ctx,
                ProposedFindingSchema.parse({
                    auditId,
                    severity: input.severity,
                    type: input.type,
                    title,
                    description: description ?? '',
                    sourceKind: FINDING_SOURCE_KIND,
                    sourceRef: input.source === 'COUNT_LINE' ? `count:${input.countId}` : `run:${input.runId}`,
                }),
            );
            target = { findingId: finding.id };
        } else {
            const requestId = await createEvidenceRequestInTx(db, ctx, { auditId, title, description: description || null });
            target = { requestId };
            requestNumber = (await db.auditEvidenceRequest.findFirst({ where: { id: requestId, tenantId: ctx.tenantId }, select: { number: true } }))?.number ?? null;
        }
        await AuditInventoryExceptionLinkRepository.add(db, ctx, target, input.commandKey, rows);
        await logEvent(db, ctx, {
            action: 'INVENTORY_FOLLOW_UP_RAISED',
            entityType: input.kind === 'FINDING' ? 'Finding' : 'AuditEvidenceRequest',
            entityId: 'findingId' in target ? target.findingId : target.requestId,
            detailsJson: {
                category: 'custom',
                event: 'inventory_follow_up_raised',
                auditId,
                kind: input.kind,
                source: input.source,
                ...(input.source === 'COUNT_LINE' ? { countId: input.countId } : { runId: input.runId }),
                exceptions: rows.length,
            },
        });
        return {
            kind: input.kind,
            findingId: 'findingId' in target ? target.findingId : null,
            requestId: 'requestId' in target ? target.requestId : null,
            requestNumber,
            raised: rows.length,
            replayed: false,
        };
    });
}

/** The counts and calculations some follow-ups came from, by number. */
async function sourcesOf(db: PrismaTx, ctx: RequestContext, rows: readonly StoredFollowUp[]): Promise<FollowUpSource[]> {
    const countIds = [...new Set(rows.flatMap(({ countId }) => (countId ? [countId] : [])))];
    const runIds = [...new Set(rows.flatMap(({ runId }) => (runId ? [runId] : [])))];
    const [counts, runs] = [await AuditInventoryCountRepository.namesOf(db, ctx, countIds), await AuditInventoryRunRepository.namesOf(db, ctx, runIds)];
    return [
        ...counts.map((count) => ({ kind: 'COUNT' as const, id: count.id, number: count.number, procedure: null, label: count.label })),
        ...runs.map((run) => ({ kind: 'RUN' as const, id: run.id, number: run.number, procedure: run.procedure as RunProcedure, label: null })),
    ].sort((a, b) => a.kind.localeCompare(b.kind) || a.number - b.number);
}

/** What raised a finding or a request, or everything raised in an audit, the newest first. */
export async function listInventoryFollowUps(ctx: RequestContext, query: InventoryFollowUpsQuery): Promise<FollowUpsView> {
    assertCanReadInventory(ctx);
    if (ctx.appPermissions?.audits?.view !== true) throw forbidden('You do not have permission to view audits.', { reason: 'NO_AUDIT_VIEW' });
    await assertInEdition(ctx);
    return runInTenantContext(ctx, async (db) => {
        let rows: StoredFollowUp[];
        let truncated = false;
        if ('auditId' in query) {
            const read = await AuditInventoryExceptionLinkRepository.ofAudit(db, ctx, query.auditId, FOLLOW_UPS_OF_AUDIT);
            truncated = read.length > FOLLOW_UPS_OF_AUDIT;
            rows = read.slice(0, FOLLOW_UPS_OF_AUDIT);
        } else {
            rows = await AuditInventoryExceptionLinkRepository.ofTarget(db, ctx, query);
        }
        return { followUps: rows.map(toView), sources: await sourcesOf(db, ctx, rows), truncated };
    });
}
