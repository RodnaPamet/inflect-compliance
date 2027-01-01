/**
 * A FINDING OR A REQUEST FROM INVENTORY EXCEPTIONS (Infleqt Audit 7f): the auditor
 * ticks up to 50 lines of a test count, rows of a calculation, items of the register or
 * documents of a cut-off test, or takes one balance that does not agree with the lists,
 * and raises them as one finding or asks the client about them in one draft request.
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
    isRaisableBalance,
    isRaisableCheck,
    isRaisableItem,
    isRaisableLine,
    keyOf,
    type FollowUpKey,
    type FollowUpKind,
} from '@/lib/audit-inventory/follow-ups';
import type { RunProcedure } from '@/lib/audit-inventory/runs';
import { judgeCheck } from '@/lib/audit-inventory/cutoff';
import { sumOf } from '@/lib/audit-inventory/ledger';
import { looksOf } from '@/lib/audit-inventory/register';
import { assertCanReadInventory, assertCanRecordInventory } from '../policies/audit-inventory.policies';
import { assertCanCreateFinding, assertFieldworkFindingLeavesClientFields } from '../policies/finding.policies';
import { assertCanCreateEvidenceRequest } from '../policies/audit-evidence-request.policies';
import { AuditInventoryCountRepository } from '../repositories/AuditInventoryCountRepository';
import { AuditInventoryRunRepository } from '../repositories/AuditInventoryRunRepository';
import { AuditInventoryReadRepository } from '../repositories/AuditInventoryReadRepository';
import { AuditInventoryLedgerRepository } from '../repositories/AuditInventoryLedgerRepository';
import { AuditInventoryCutoffRepository } from '../repositories/AuditInventoryCutoffRepository';
import { AuditInventoryExceptionLinkRepository, isLive, type FollowUpToAdd, type StoredFollowUp } from '../repositories/AuditInventoryExceptionLinkRepository';
import { holdAudit, holdCount, holdCutoffTest, holdRun } from '../services/audit-inventory-hold';
import { judgeStoredLines } from '../services/audit-inventory-count-results';
import { cleanOrNull, cleanText } from '../services/audit-inventory-records';
import { logEvent } from '../events/audit';
import { createFindingInTx } from './finding';
import { createEvidenceRequestInTx } from './audit-evidence-requests';
import { checkFacts } from './audit-inventory-cutoff';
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
    source: FollowUpKey['source'];
    countId: string | null;
    lineId: string | null;
    runId: string | null;
    outcome: string | null;
    rank: number | null;
    /** Of an item of the register. */
    datasetId: string | null;
    itemCode: string | null;
    /** Of a balance in the accounts. */
    balanceId: string | null;
    /** Of a document of a cut-off test. */
    testId: string | null;
    docNo: string | null;
    flow: string | null;
    bookedOn: string | null;
    kind: FollowUpKind;
    findingId: string | null;
    requestId: string | null;
    requestNumber: number | null;
    /** Its finding is not in the bin, its request is not cancelled. */
    live: boolean;
    createdAt: string;
}

export interface FollowUpSource {
    /** A test count, a calculation, a stock list (the register), a balance in the accounts, a cut-off test. */
    kind: 'COUNT' | 'RUN' | 'LIST' | 'BALANCE' | 'CUTOFF';
    id: string;
    /** The audit it is of: the register and the accounts are opened by audit. */
    auditId: string;
    /** In its audit; null for a stock list. */
    number: number | null;
    /** Of a run. */
    procedure: RunProcedure | null;
    /** Of a count, or a stock list. */
    label: string | null;
    /** A stock list that was deleted since. */
    deleted: boolean;
}

export interface FollowUpsView {
    followUps: FollowUpView[];
    /** The counts and calculations they came from, for the way back. */
    sources: FollowUpSource[];
    /** More were raised than are listed. */
    truncated: boolean;
}

const isoDay = (day: Date | null) => (day === null ? null : day.toISOString().slice(0, 10));

function keyOfRow(row: StoredFollowUp): FollowUpKey {
    switch (row.source) {
        case 'COUNT_LINE':
            return { source: 'COUNT_LINE', countId: row.countId!, lineId: row.countLineId! };
        case 'RESULT':
            return { source: 'RESULT', runId: row.runId!, outcome: row.resultOutcome!, rank: row.resultRank! };
        case 'ITEM':
            return { source: 'ITEM', datasetId: row.datasetId!, code: row.itemCode! };
        case 'LEDGER':
            return { source: 'LEDGER', balanceId: row.ledgerBalanceId! };
        default:
            return { source: 'CUTOFF', testId: row.cutoffCheck!.testId, docNo: row.docNo!, flow: row.cutoffCheck!.flow, bookedOn: isoDay(row.cutoffCheck!.bookedOn) };
    }
}

const kindOf = (row: StoredFollowUp): FollowUpKind => (row.findingId !== null ? 'FINDING' : 'REQUEST');

const toView = (row: StoredFollowUp): FollowUpView => ({
    id: row.id,
    source: row.source as FollowUpView['source'],
    countId: row.countId,
    lineId: row.countLineId,
    runId: row.runId,
    outcome: row.resultOutcome,
    rank: row.resultRank,
    datasetId: row.datasetId,
    itemCode: row.itemCode,
    balanceId: row.ledgerBalanceId,
    testId: row.cutoffCheck?.testId ?? null,
    docNo: row.docNo,
    flow: row.cutoffCheck?.flow ?? null,
    bookedOn: isoDay(row.cutoffCheck?.bookedOn ?? null),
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
    if (input.source === 'RESULT') {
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
    if (input.source === 'ITEM') {
        const list = await AuditInventoryReadRepository.get(db, ctx, input.datasetId);
        if (!list || list.status === 'DELETED') throw notFound('Stock list not found');
        const { assertOpen } = await holdAudit(db, ctx, list.auditId);
        if (new Set(input.codes).size !== input.codes.length) throw badRequest('An item is named twice.', { reason: 'NAMED_TWICE' });
        const items = await AuditInventoryReadRepository.itemsOfCodes(db, ctx, list.id, input.codes);
        if (items.length !== input.codes.length) throw notFound('Item not found');
        if (items.some((item) => !isRaisableItem(looksOf(item)))) {
            throw new ConflictError('An item shows nothing the register looks for, so there is nothing to raise about it.', { reason: 'NOT_AN_EXCEPTION' });
        }
        return {
            auditId: list.auditId,
            assertOpen,
            rows: items.map((item) => ({ auditId: list.auditId, key: { source: 'ITEM', datasetId: list.id, code: item.itemCode }, itemCode: item.itemCode })),
        };
    }
    if (input.source === 'LEDGER') {
        const found = await AuditInventoryLedgerRepository.get(db, ctx, input.balanceId);
        if (!found) throw notFound('Balance not found');
        const { assertOpen } = await holdAudit(db, ctx, found.auditId);
        const listTotal = sumOf(found.lists.map(({ listTotal: total }) => total.toFixed()));
        const linesWithoutValue = found.lists.reduce((sum, { linesWithoutValue: missing }) => sum + missing, 0);
        if (!isRaisableBalance({ listTotal, balance: found.balance.toFixed(), linesWithoutValue })) {
            throw new ConflictError('The stock lists agree with this balance, so there is nothing to raise about it.', { reason: 'NOT_AN_EXCEPTION' });
        }
        return { auditId: found.auditId, assertOpen, rows: [{ auditId: found.auditId, key: { source: 'LEDGER', balanceId: found.id }, itemCode: null }] };
    }
    const { test, assertOpen } = await holdCutoffTest(db, ctx, input.testId);
    const documentKey = ({ docNo, flow, bookedOn }: { docNo: string; flow: string; bookedOn: string | null }) => `${flow}:${bookedOn ?? 'none'}:${docNo}`;
    if (new Set(input.documents.map(documentKey)).size !== input.documents.length) throw badRequest('A document is named twice.', { reason: 'NAMED_TWICE' });
    const checks = await AuditInventoryCutoffRepository.checksOfNumbers(db, ctx, test.id, [...new Set(input.documents.map(({ docNo }) => docNo))]);
    // The last check of a document counts.
    const last = new Map<string, (typeof checks)[number]>();
    for (const check of checks) {
        const key = documentKey({ docNo: check.docNo, flow: check.flow, bookedOn: isoDay(check.bookedOn) });
        const before = last.get(key);
        if (!before || before.ordinal < check.ordinal) last.set(key, check);
    }
    const periodEnd = isoDay(test.periodEndOn)!;
    const rows: FollowUpToAdd[] = [];
    for (const document of input.documents) {
        const check = last.get(documentKey(document));
        if (!check) throw notFound('Document not found');
        if (!isRaisableCheck(judgeCheck(checkFacts(check), periodEnd))) {
            throw new ConflictError('A document was found booked on the right side, so there is nothing to raise about it.', { reason: 'NOT_AN_EXCEPTION' });
        }
        rows.push({ auditId: test.auditId, key: { source: 'CUTOFF', testId: test.id, docNo: check.docNo, flow: check.flow, bookedOn: isoDay(check.bookedOn) }, itemCode: null, cutoffCheckId: check.id });
    }
    return { auditId: test.auditId, assertOpen, rows };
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

/** The record an act is about, by id. */
function actedOn(input: RaiseInventoryFollowUpInput): string {
    switch (input.source) {
        case 'COUNT_LINE':
            return input.countId;
        case 'RESULT':
            return input.runId;
        case 'ITEM':
            return input.datasetId;
        case 'LEDGER':
            return input.balanceId;
        case 'CUTOFF':
            return input.testId;
    }
}

const SOURCE_REF: Record<RaiseInventoryFollowUpInput['source'], string> = { COUNT_LINE: 'count', RESULT: 'run', ITEM: 'list', LEDGER: 'balance', CUTOFF: 'cutoff' };
/** What a finding says it came from: an id, never an item or a document. */
const sourceRefOf = (input: RaiseInventoryFollowUpInput) => `${SOURCE_REF[input.source]}:${actedOn(input)}`;

const NAMED_IN: Record<RaiseInventoryFollowUpInput['source'], string> = { COUNT_LINE: 'countId', RESULT: 'runId', ITEM: 'datasetId', LEDGER: 'balanceId', CUTOFF: 'testId' };
/** For the audit row: the record by id. */
const namedIn = (input: RaiseInventoryFollowUpInput) => ({ [NAMED_IN[input.source]]: actedOn(input) });

/** Raise up to 50 exceptions of one count, calculation, stock list or cut-off test, or one balance, as one finding, or ask the client about them in one draft request. */
export async function raiseInventoryFollowUp(ctx: RequestContext, input: RaiseInventoryFollowUpInput): Promise<RaisedFollowUpView> {
    assertCanRecordInventory(ctx);
    if (input.kind === 'FINDING') {
        assertCanCreateFinding(ctx);
        // Nothing of the client's is set from here: no assignee, owner, due date, cause or action.
        assertFieldworkFindingLeavesClientFields(ctx, {});
    } else {
        await assertCanCreateEvidenceRequest(ctx, actedOn(input));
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
                    sourceRef: sourceRefOf(input),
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
                ...namedIn(input),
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

/** The counts, calculations, lists, balances and cut-off tests some follow-ups came from. */
async function sourcesOf(db: PrismaTx, ctx: RequestContext, rows: readonly StoredFollowUp[]): Promise<FollowUpSource[]> {
    const idsOf = (of: (row: StoredFollowUp) => string | null | undefined) => [...new Set(rows.flatMap((row) => of(row) ?? []))];
    const [counts, runs, lists, balances, tests] = [
        await AuditInventoryCountRepository.namesOf(db, ctx, idsOf(({ countId }) => countId)),
        await AuditInventoryRunRepository.namesOf(db, ctx, idsOf(({ runId }) => runId)),
        await AuditInventoryReadRepository.namesOf(db, ctx, idsOf((row) => (row.source === 'ITEM' ? row.datasetId : null))),
        await AuditInventoryLedgerRepository.numbersOf(db, ctx, idsOf(({ ledgerBalanceId }) => ledgerBalanceId)),
        await AuditInventoryCutoffRepository.numbersOf(db, ctx, idsOf(({ cutoffCheck }) => cutoffCheck?.testId)),
    ];
    // Each source is of one audit; the rows that name it say which.
    const auditOf = new Map<string, string>();
    for (const row of rows) for (const id of [row.countId, row.runId, row.source === 'ITEM' ? row.datasetId : null, row.ledgerBalanceId, row.cutoffCheck?.testId]) if (id) auditOf.set(id, row.auditId);
    const none = { procedure: null, label: null, deleted: false };
    const sources = [
        ...counts.map((count) => ({ ...none, kind: 'COUNT' as const, id: count.id, number: count.number, label: count.label })),
        ...runs.map((run) => ({ ...none, kind: 'RUN' as const, id: run.id, number: run.number, procedure: run.procedure as RunProcedure })),
        // A list deleted since still names its items: the link keeps the code.
        ...idsOf((row) => (row.source === 'ITEM' ? row.datasetId : null)).map((id) => ({ ...none, kind: 'LIST' as const, id, number: null, label: lists.get(id)?.label ?? null, deleted: lists.get(id)?.deleted ?? true })),
        ...balances.map((balance) => ({ ...none, kind: 'BALANCE' as const, id: balance.id, number: balance.ordinal })),
        ...tests.map((test) => ({ ...none, kind: 'CUTOFF' as const, id: test.id, number: test.number })),
    ];
    return sources.map((source) => ({ ...source, auditId: auditOf.get(source.id)! })).sort((a, b) => a.kind.localeCompare(b.kind) || (a.number ?? 0) - (b.number ?? 0) || a.id.localeCompare(b.id));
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
