/**
 * The PM module's checklist records (Islestone module A33b; Islestone's
 * `usecases/checklist-record.ts`, sub-phase 4.5b, same licensor; its owner
 * decisions 466 to 480, ADR 0018, and ADR 0006 "Checklist record", "Check result",
 * "Sign-off").
 *
 * - A record runs one version of a checklist in one project, optionally against
 *   one work item. It is Started, then Completed or Cancelled, and never changes
 *   after either (the triggers hold it for every writer).
 * - **Every write takes the record's row first**, then (a failure item) the
 *   project's sequence row, then item rows.
 * - **Results** are written only by {@link recordCheckResult}: the value, a remark,
 *   a work item (opened here through `createWorkItemInTx`, or an existing open one
 *   of the project). Sections are gated in order by their sign-offs
 *   (`sectionGates`); a signed section's results no longer change.
 * - **Sign-offs** are a person's act, by the named signer alone, over a section
 *   whose results are all in and complete (`sectionReady`: zero is never
 *   complete). Completion asks the same of the whole record (`completionProblems`).
 *   A result, a sign-off, a signer's name, a move, a completion and a cancel are
 *   the signed-in person's: an API key and an agent are refused
 *   (`assertActingAsPerson`).
 * - **The move** onto a newer version is {@link moveChecklistRecordToVersion}'s
 *   alone, under the transaction-local marker the triggers read.
 * - **Files as evidence** are attachments of a result (A32d, `./checklist-evidence.ts`):
 *   a check that asks for evidence is complete with an available file, a section is
 *   signed only once none of its files is still being checked or held, and the
 *   hashes of the available ones are part of what a sign-off and a completion hash.
 * - Audit entries name ids, numbers, values and hashes: never a remark, a reason,
 *   a title or a file name. A refusal past a route's key writes the `AUTHZ_DENIED`
 *   entry a route denial writes (`refusePm`).
 */
import type { CheckResultValue, WorkItemPriority } from '@prisma/client';

import { sha256Hex } from '@/app-layer/domain/pm/checklist-version';
import { formatKey } from '@/app-layer/domain/pm/work-item-key';
import { logEvent } from '@/app-layer/events/audit';
import { assertActingAsPerson } from '@/app-layer/policies/person-only.policies';
import { assertCanReadChecklists, assertCanRecordChecklists, mayReadChecklists, mayRecordChecklists } from '@/app-layer/policies/pm/checklist';
import { visibleProjects, type ProjectVisibility } from '@/app-layer/policies/pm/project-visibility';
import { mayManageWorkConfig } from '@/app-layer/policies/pm/work-config';
import { assertCanCreateWorkItem, assertCanReadWorkItems, mayCreateWorkItem } from '@/app-layer/policies/pm/work-item';
import { ChecklistRepository } from '@/app-layer/repositories/pm/ChecklistRepository';
import {
    ChecklistRecordRepository,
    type CheckResultRow,
    type ChecklistRecordCheckRow,
    type ChecklistRecordHeader,
    type ChecklistRecordSectionRow,
    type SignOffRow,
} from '@/app-layer/repositories/pm/ChecklistRecordRepository';
import { FileRepository } from '@/app-layer/repositories/pm/FileRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { RecipientListRepository } from '@/app-layer/repositories/pm/RecipientListRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import { isPersonContext } from '@/app-layer/request-context-kind';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError, badRequest, notFound } from '@/lib/errors/types';
import { canonicalChecklistRecord, canonicalSectionResults, type CanonicalResult } from '@/lib/pm/checklists/canonical';
import { completionProblems, resultGaps, sectionReady, type JudgedSection } from '@/lib/pm/checklists/completion';
import { planChecklistRecordMove, type MovePlan, type MoveVersion } from '@/lib/pm/checklists/record-move';
import {
    CHECK_REMARK_MAX,
    ITEM_RECORDS_TAKE,
    RECORDS_PAGE,
    RECORD_CANCEL_REASON_MAX,
    RECORD_NAME_MAX,
    type CheckResultSaved,
    type ChecklistRecordCheckData,
    type ChecklistRecordData,
    type ChecklistRecordItemRef,
    type ChecklistRecordListData,
    type ChecklistRecordRemovedResult,
    type ChecklistRecordResultData,
    type ChecklistRecordSectionData,
    type ChecklistRecordStatus,
    type ChecklistRecordSummary,
    type CompletionProblem,
    type EvidenceCounts,
    type MovePreviewData,
    type RecordPdfData,
    type WorkItemChecklistRecordsData,
} from '@/lib/pm/checklists/record-types';
import { sectionGates } from '@/lib/pm/checklists/section-gates';
import { logger } from '@/lib/observability/logger';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { isPmFilesOpen } from '@/lib/pm/files/config';
import { sanitizePlainText } from '@/lib/security/sanitize';

import { attachmentDataOf } from './attachment';
import { recordChecklistEvent } from './automation-events';
import { ringSignOffs } from './bells';
import { afterRecordCompleted, PDF_WINDOW_MS, recordPdfsAreFiled } from './checklist-record-pdf-queue';
import type { ItemTextInput } from './item-text';
import { refuseForSeat } from './person-refusal';
import { refusePm } from './policy';
import { inProjectSequenceQueue } from './project-sequence-queue';
import { createWorkItemInTx } from './work-item';
import { assertProjectWritable, loadVisibleItem, preconditionRequired } from './work-item-shared';

const NO_EVIDENCE: EvidenceCounts = { available: 0, checking: 0, held: 0 };

// ─── Refusals ───────────────────────────────────────────────────────────────

function versionConflict(current: number): ConflictError {
    return new ConflictError('This was changed by someone else. Reload and try again.', { reason: 'VERSION_CONFLICT', currentVersion: current });
}

function assertStarted(header: Pick<ChecklistRecordHeader, 'status'>) {
    if (header.status === 'COMPLETED') throw new ConflictError('The checklist record is completed.', { reason: 'RECORD_COMPLETED' });
    if (header.status === 'CANCELLED') throw new ConflictError('The checklist record is cancelled.', { reason: 'RECORD_CANCELLED' });
}

function oneLine(raw: string): string {
    return sanitizePlainText(raw).replace(/[\r\n\t]+/g, ' ').trim();
}

function cleanName(raw: string | null | undefined): string | null {
    if (raw === null || raw === undefined) return null;
    const name = oneLine(raw);
    if (name.length > RECORD_NAME_MAX) throw badRequest(`A checklist record's name is at most ${RECORD_NAME_MAX} characters.`, { reason: 'RECORD_NAME_TOO_LONG' });
    return name || null;
}

function cleanText(raw: string | null | undefined, max: number, reason: string): string | null {
    if (raw === null || raw === undefined) return null;
    const text = sanitizePlainText(raw).trim();
    if (text.length > max) throw badRequest(`This text is at most ${max} characters.`, { reason });
    return text || null;
}

// ─── State ──────────────────────────────────────────────────────────────────

interface Evidence {
    counts: Map<string, EvidenceCounts>;
    hashes: Map<string, string[]>;
}

interface State {
    sections: ChecklistRecordSectionRow[];
    checks: ChecklistRecordCheckRow[];
    /** Every result, the ones a move removed included. */
    results: CheckResultRow[];
    /** The live sign-off rows. */
    signOffs: SignOffRow[];
    evidence: Evidence;
}

async function loadState(db: PrismaTx, ctx: RequestContext, header: Pick<ChecklistRecordHeader, 'id' | 'versionId'>): Promise<State> {
    const [sections, checks, results, signOffs, evidence] = await Promise.all([
        ChecklistRecordRepository.versionSections(db, ctx, header.versionId),
        ChecklistRecordRepository.versionChecks(db, ctx, header.versionId),
        ChecklistRecordRepository.results(db, ctx, header.id),
        ChecklistRecordRepository.signOffs(db, ctx, header.id, { live: true }),
        ChecklistRecordRepository.evidenceOf(db, ctx, header.id),
    ]);
    return { sections, checks, results, signOffs, evidence };
}

interface JudgedState {
    judged: Array<JudgedSection & { row: ChecklistRecordSectionRow; signOff: SignOffRow | null; state: 'open' | 'waiting' | 'signed'; waitsForSectionId: string | null; ready: boolean }>;
    liveByCheck: Map<string, CheckResultRow>;
    problems: CompletionProblem[];
}

/** The pure reading of a record's rows: gates, gaps, readiness and what completion still misses. */
function judge(state: State): JudgedState {
    const liveByCheck = new Map(state.results.filter((r) => r.removedInVersionNumber === null).map((r) => [r.checkId, r]));
    const signOffBySection = new Map(state.signOffs.map((s) => [s.sectionId, s]));
    const gates = sectionGates(
        state.sections.map((s) => {
            const row = signOffBySection.get(s.id);
            return { id: s.id, position: s.position, signOff: s.signOffRequired ? { signed: !!row?.signedAt } : null };
        }),
    );
    const judged = state.sections.map((s) => {
        const checks = state.checks
            .filter((c) => c.sectionId === s.id)
            .map((c) => {
                const r = liveByCheck.get(c.id);
                return {
                    id: c.id,
                    evidenceRequired: c.evidenceRequired,
                    failNeedsWorkItem: c.failNeedsWorkItem,
                    notApplicableAllowed: c.notApplicableAllowed,
                    result: r ? { value: r.value, hasWorkItem: r.workItemId !== null, evidence: state.evidence.counts.get(r.id) ?? NO_EVIDENCE } : null,
                };
            });
        const signOff = signOffBySection.get(s.id) ?? null;
        const gate = gates.get(s.id)!;
        return {
            id: s.id,
            signOffRequired: s.signOffRequired,
            signed: !!signOff?.signedAt,
            checks,
            row: s,
            signOff,
            state: gate.state,
            waitsForSectionId: gate.waitsForSectionId,
            ready: sectionReady(checks),
        };
    });
    return { judged, liveByCheck, problems: completionProblems(judged) };
}

/** The sections whose sign-off `userId` may give now: named, unsigned, open and ready. */
function signableBy(j: JudgedState, userId: string): string[] {
    return j.judged.filter((s) => s.signOff && !s.signOff.signedAt && s.signOff.signerUserId === userId && s.state === 'open' && s.ready).map((s) => s.id);
}

/** The sign-offs their signer could give now: named, unsigned, the section open and ready. */
function readySignOffIds(j: JudgedState): string[] {
    return j.judged.flatMap((s) => (s.signOff && !s.signOff.signedAt && s.signOff.signerUserId && s.state === 'open' && s.ready ? [s.signOff.id] : []));
}

/** The ones a write made ready, `before` it and `after` it. */
function newlyReady(before: JudgedState, after: JudgedState): string[] {
    const were = new Set(readySignOffIds(before));
    return readySignOffIds(after).filter((id) => !were.has(id));
}

function canonicalResultOf(state: State, checkKey: string, r: CheckResultRow): CanonicalResult {
    return {
        checkKey,
        value: r.value,
        recordedByUserId: r.recordedByUserId,
        recordedAt: r.recordedAt.toISOString(),
        remarkHash: r.remark ? sha256Hex(r.remark) : null,
        workItemId: r.workItemId,
        workItemOpenedHere: r.workItemOpenedHere,
        evidenceHashes: state.evidence.hashes.get(r.id) ?? [],
    };
}

function sectionResultsHash(state: State, j: JudgedState, section: ChecklistRecordSectionRow): string {
    const results = state.checks
        .filter((c) => c.sectionId === section.id)
        .flatMap((c) => {
            const r = j.liveByCheck.get(c.id);
            return r ? [canonicalResultOf(state, c.checkKey, r)] : [];
        });
    return sha256Hex(canonicalSectionResults(section.sectionKey, section.contentHash, results));
}

// ─── People ─────────────────────────────────────────────────────────────────

/**
 * Who among `userIds` may sign in this project: ACTIVE members who read checklists
 * and see the project. A write reads them `FOR KEY SHARE` (`lock`), so a removal in
 * flight is waited for.
 */
const eligibleSigners = (db: PrismaTx, ctx: RequestContext, projectId: string, userIds: readonly string[], lock: boolean): Promise<Set<string>> =>
    PmMemberRepository.checklistReadersAmong(db, ctx, projectId, [...new Set(userIds)], lock);

async function refuseSigner(db: PrismaTx, ctx: RequestContext, userIds: readonly string[]): Promise<never> {
    await refuseForSeat(db, ctx, userIds, { reason: 'SIGNER_NOT_ELIGIBLE', userIds: [...userIds] });
    throw badRequest('A signer must be an active member who reads checklists and sees the project.', { reason: 'SIGNER_NOT_ELIGIBLE', userIds: [...userIds] });
}

async function peopleOf(db: PrismaTx, ctx: RequestContext, ids: Iterable<string | null | undefined>): Promise<Record<string, string | null>> {
    const wanted = [...new Set([...ids].filter((id): id is string => typeof id === 'string'))];
    const parties = await PmMemberRepository.partiesOf(db, ctx, wanted);
    return Object.fromEntries([...parties].map(([userId, p]) => [userId, p.name]));
}

function mayManageChecklistRecord(ctx: RequestContext, header: Pick<ChecklistRecordHeader, 'startedByUserId'>): boolean {
    return header.startedByUserId === ctx.userId || mayManageWorkConfig(ctx);
}

// ─── Shapes ─────────────────────────────────────────────────────────────────

function summaryOf(h: ChecklistRecordHeader, counts: { checks: number; passed: number; failed: number; notApplicable: number } | undefined, names: Record<string, string | null>): ChecklistRecordSummary {
    const c = counts ?? { checks: 0, passed: 0, failed: 0, notApplicable: 0 };
    return {
        id: h.id,
        projectId: h.projectId,
        checklistId: h.checklistId,
        checklistName: h.checklistName,
        versionNumber: h.versionNumber,
        name: h.name,
        status: h.status as ChecklistRecordStatus,
        workItemId: h.workItemId,
        startedByUserId: h.startedByUserId,
        startedByName: names[h.startedByUserId] ?? null,
        startedAt: h.startedAt.toISOString(),
        completedAt: h.completedAt?.toISOString() ?? null,
        cancelledAt: h.cancelledAt?.toISOString() ?? null,
        counts: { checks: c.checks, recorded: c.passed + c.failed + c.notApplicable, passed: c.passed, failed: c.failed, notApplicable: c.notApplicable },
    };
}

async function itemRefs(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, ids: Iterable<string | null>): Promise<Map<string, ChecklistRecordItemRef>> {
    const wanted = [...new Set([...ids].filter((id): id is string => id !== null))];
    const rows = await WorkItemRepository.refsByIds(db, ctx, v, wanted);
    const out = new Map<string, ChecklistRecordItemRef>();
    for (const id of wanted) out.set(id, { id, key: null, title: null });
    for (const r of rows) out.set(r.id, { id: r.id, key: formatKey(r.project.keyPrefix, r.number), title: r.title });
    return out;
}

function resultDataOf(state: State, check: ChecklistRecordCheckRow, r: CheckResultRow, refs: Map<string, ChecklistRecordItemRef>): ChecklistRecordResultData {
    const evidence = state.evidence.counts.get(r.id) ?? NO_EVIDENCE;
    return {
        id: r.id,
        value: r.value,
        remark: r.remark,
        workItem: r.workItemId ? (refs.get(r.workItemId) ?? { id: r.workItemId, key: null, title: null }) : null,
        workItemOpenedHere: r.workItemOpenedHere,
        recordedByUserId: r.recordedByUserId,
        recordedAt: r.recordedAt.toISOString(),
        version: r.version,
        evidence,
        gaps: resultGaps(check, { value: r.value, hasWorkItem: r.workItemId !== null, evidence }),
    };
}

async function viewOf(db: PrismaTx, ctx: RequestContext, v: ProjectVisibility, header: ChecklistRecordHeader): Promise<ChecklistRecordData> {
    const state = await loadState(db, ctx, header);
    const j = judge(state);
    const removedRows = state.results.filter((r) => r.removedInVersionNumber !== null);
    const [refs, removedChecks, cancelReason] = await Promise.all([
        itemRefs(db, ctx, v, [header.workItemId, ...state.results.map((r) => r.workItemId)]),
        ChecklistRecordRepository.checksByIds(db, ctx, removedRows.map((r) => r.checkId)),
        header.status === 'CANCELLED' ? ChecklistRecordRepository.cancelReasonOf(db, ctx, header.id) : Promise.resolve(null),
    ]);
    const people = await peopleOf(db, ctx, [
        header.startedByUserId,
        header.completedByUserId,
        header.cancelledByUserId,
        ...state.results.map((r) => r.recordedByUserId),
        ...state.signOffs.flatMap((s) => [s.signerUserId, s.signedByUserId]),
    ]);
    const titleOf = new Map(state.sections.map((s) => [s.id, s.title]));
    const sections: ChecklistRecordSectionData[] = j.judged.map((s) => {
        const waits = s.waitsForSectionId ? j.judged.find((x) => x.id === s.waitsForSectionId) : undefined;
        return {
            id: s.id,
            sectionKey: s.row.sectionKey,
            title: s.row.title,
            signOffRequired: s.row.signOffRequired,
            state: s.state,
            waitsFor: waits ? { sectionId: waits.id, title: titleOf.get(waits.id) ?? '', signerUserId: waits.signOff?.signerUserId ?? null } : null,
            signOff: s.signOff
                ? {
                      id: s.signOff.id,
                      signerUserId: s.signOff.signerUserId,
                      signedByUserId: s.signOff.signedByUserId,
                      signedAt: s.signOff.signedAt?.toISOString() ?? null,
                      resultsHash: s.signOff.resultsHash,
                      ready: s.ready,
                      carried: s.signOff.carriedFromSignOffId !== null,
                  }
                : null,
            checks: state.checks
                .filter((c) => c.sectionId === s.id)
                .map((c): ChecklistRecordCheckData => {
                    const r = j.liveByCheck.get(c.id);
                    return {
                        id: c.id,
                        checkKey: c.checkKey,
                        title: c.title,
                        guidance: c.guidanceText,
                        evidenceRequired: c.evidenceRequired,
                        failNeedsWorkItem: c.failNeedsWorkItem,
                        notApplicableAllowed: c.notApplicableAllowed,
                        workItemTypeId: c.workItemTypeId,
                        result: r ? resultDataOf(state, c, r, refs) : null,
                    };
                }),
        };
    });
    const removedCheck = new Map(removedChecks.map((c) => [c.id, c]));
    const removed: ChecklistRecordRemovedResult[] = removedRows.map((r) => ({
        id: r.id,
        checkTitle: removedCheck.get(r.checkId)?.title ?? '',
        sectionTitle: removedCheck.get(r.checkId)?.section.title ?? '',
        removedInVersionNumber: r.removedInVersionNumber!,
        value: r.value,
        remark: r.remark,
        workItem: r.workItemId ? (refs.get(r.workItemId) ?? null) : null,
        recordedByUserId: r.recordedByUserId,
        recordedAt: r.recordedAt.toISOString(),
        evidence: state.evidence.counts.get(r.id) ?? NO_EVIDENCE,
    }));
    const counts = { checks: state.checks.length, passed: 0, failed: 0, notApplicable: 0 };
    for (const r of j.liveByCheck.values()) {
        if (r.value === 'PASSED') counts.passed++;
        else if (r.value === 'FAILED') counts.failed++;
        else counts.notApplicable++;
    }
    const open = header.status === 'STARTED' && header.projectArchivedAt === null;
    const record = open && mayRecordChecklists(ctx);
    const person = isPersonContext(ctx);
    return {
        ...summaryOf(header, counts, people),
        project: { id: header.projectId, name: header.projectName, keyPrefix: header.projectKeyPrefix, archived: header.projectArchivedAt !== null },
        recipientListId: header.recipientListId,
        workItem: header.workItemId ? (refs.get(header.workItemId) ?? null) : null,
        completedByUserId: header.completedByUserId,
        cancelledByUserId: header.cancelledByUserId,
        cancelReason,
        contentHash: header.contentHash,
        supersedesChecklistRecordId: header.supersedesChecklistRecordId,
        version: header.version,
        newerVersionNumber: header.status === 'STARTED' && header.checklistCurrentVersionNumber > header.versionNumber ? header.checklistCurrentVersionNumber : null,
        sections,
        removed,
        ...(isPmFilesOpen() ? { files: true as const } : {}),
        ...(isPmFilesOpen() && header.status === 'COMPLETED' ? { pdf: await filedPdfOf(db, ctx, header) } : {}),
        missing: header.status === 'STARTED' ? j.problems : [],
        people,
        viewer: {
            record: record && person,
            openWorkItem: record && person && mayCreateWorkItem(ctx),
            edit: record,
            manage: open && person && mayRecordChecklists(ctx) && mayManageChecklistRecord(ctx, header),
            complete: record && person && j.problems.length === 0,
            signs: person && open ? signableBy(j, ctx.userId) : [],
        },
    };
}

/** A completed record's filed PDF (A32f), and whether one may still come. */
async function filedPdfOf(db: PrismaTx, ctx: RequestContext, header: Pick<ChecklistRecordHeader, 'id' | 'completedAt'>): Promise<RecordPdfData> {
    const live = (await FileRepository.listRecordPdfs(db, ctx, header.id)).find((p) => p.deletedAt === null);
    if (live) return { attachment: attachmentDataOf(ctx, live, new Map(), false), preparing: false };
    return { attachment: null, preparing: recordPdfsAreFiled() && header.completedAt !== null && Date.now() - header.completedAt.getTime() < PDF_WINDOW_MS };
}

/** Lock the record and read it under the caller's visibility: the first statements of every write. */
async function openWrite(db: PrismaTx, ctx: RequestContext, id: string): Promise<{ v: ProjectVisibility; header: ChecklistRecordHeader }> {
    const v = await visibleProjects(ctx, db);
    if (!(await ChecklistRecordRepository.lock(db, ctx, id))) throw notFound('Checklist record not found');
    const header = await ChecklistRecordRepository.header(db, ctx, v, id);
    if (!header) throw notFound('Checklist record not found');
    return { v, header };
}

function noticed(header: ChecklistRecordHeader) {
    return { id: header.id, projectId: header.projectId, version: header.version, versionId: header.versionId };
}

// ─── Reads ──────────────────────────────────────────────────────────────────

export interface ListChecklistRecordsQuery {
    projectId?: string;
    checklistId?: string;
    status?: ChecklistRecordStatus;
    startedByUserId?: string;
    workItemId?: string;
    startedFrom?: string;
    startedBefore?: string;
    cursor?: string;
    limit?: number;
}

function decodeCursor(raw: string | undefined) {
    if (!raw) return undefined;
    const [at, id] = Buffer.from(raw, 'base64url').toString('utf8').split('|');
    const startedAt = new Date(at ?? '');
    if (!id || Number.isNaN(startedAt.getTime())) throw badRequest('The cursor is not valid.', { reason: 'CURSOR_INVALID' });
    return { startedAt, id };
}

function dateOf(raw: string | undefined, reason: string): Date | undefined {
    if (!raw) return undefined;
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) throw badRequest('The date is not valid.', { reason });
    return d;
}

/** `GET /pm/checklist-records`: the records of the projects the caller sees, newest first. */
export async function listChecklistRecords(ctx: RequestContext, query: ListChecklistRecordsQuery = {}): Promise<ChecklistRecordListData> {
    await assertCanReadChecklists(ctx);
    const take = Math.min(Math.max(query.limit ?? RECORDS_PAGE, 1), RECORDS_PAGE);
    return runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const rows = await ChecklistRecordRepository.list(
            db,
            ctx,
            v,
            {
                projectId: query.projectId,
                checklistId: query.checklistId,
                status: query.status,
                startedByUserId: query.startedByUserId === 'me' ? ctx.userId : query.startedByUserId,
                workItemId: query.workItemId,
                startedFrom: dateOf(query.startedFrom, 'STARTED_FROM_INVALID'),
                startedBefore: dateOf(query.startedBefore, 'STARTED_BEFORE_INVALID'),
            },
            take + 1,
            decodeCursor(query.cursor),
        );
        const page = rows.slice(0, take);
        const [counts, names] = await Promise.all([ChecklistRecordRepository.countsFor(db, ctx, page), peopleOf(db, ctx, page.map((r) => r.startedByUserId))]);
        const last = page[page.length - 1];
        return {
            records: page.map((h) => summaryOf(h, counts.get(h.id), names)),
            nextCursor: rows.length > take && last ? Buffer.from(`${last.startedAt.toISOString()}|${last.id}`, 'utf8').toString('base64url') : null,
        };
    });
}

/** One record as this reader sees it, in the caller's transaction and behind its gate. */
export async function readChecklistRecordInTx(db: PrismaTx, ctx: RequestContext, id: string): Promise<ChecklistRecordData> {
    const v = await visibleProjects(ctx, db);
    const header = await ChecklistRecordRepository.header(db, ctx, v, id);
    if (!header) throw notFound('Checklist record not found');
    return viewOf(db, ctx, v, header);
}

/** `GET /pm/checklist-records/:id`. */
export async function getChecklistRecord(ctx: RequestContext, id: string): Promise<ChecklistRecordData> {
    await assertCanReadChecklists(ctx);
    return runInPmReadContext(ctx, (db) => readChecklistRecordInTx(db, ctx, id));
}

/** `GET /pm/work-items/:id/checklist-records`: the records run against an item, and where it was opened from. */
export async function listWorkItemChecklistRecords(ctx: RequestContext, workItemId: string): Promise<WorkItemChecklistRecordsData> {
    await assertCanReadWorkItems(ctx);
    return runInPmReadContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const item = await loadVisibleItem(db, ctx, v, workItemId);
        const start = mayRecordChecklists(ctx) && item.project.archivedAt === null;
        if (!mayReadChecklists(ctx)) {
            // A reader of the item who does not read checklists learns only that some exist.
            return { records: [], hidden: await ChecklistRecordRepository.countForItem(db, ctx, workItemId), openedFrom: null, viewer: { start: false } };
        }
        const [rows, opened] = await Promise.all([
            ChecklistRecordRepository.list(db, ctx, v, { workItemId }, ITEM_RECORDS_TAKE),
            ChecklistRecordRepository.resultsNamingItem(db, ctx, workItemId),
        ]);
        const [counts, names] = await Promise.all([ChecklistRecordRepository.countsFor(db, ctx, rows), peopleOf(db, ctx, rows.map((r) => r.startedByUserId))]);
        const from = opened[0] ? await ChecklistRecordRepository.header(db, ctx, v, opened[0].recordId) : null;
        return {
            records: rows.map((h) => summaryOf(h, counts.get(h.id), names)),
            hidden: 0,
            openedFrom: from && opened[0] ? { recordId: from.id, checklistName: from.checklistName, recordName: from.name, checkTitle: opened[0].check.title } : null,
            viewer: { start },
        };
    });
}

// ─── Start ──────────────────────────────────────────────────────────────────

export interface StartChecklistRecordInput {
    checklistId: string;
    projectId: string;
    workItemId?: string | null;
    name?: string | null;
    /** Who is told when the record completes; the checklist's default when absent. */
    recipientListId?: string | null;
    /** A signer per section that asks for one, by section key; the version's suggestion when absent. */
    signers?: Readonly<Record<string, string>>;
    /** A completed record of the same checklist and project this one corrects. */
    supersedesChecklistRecordId?: string | null;
}

async function usableList(db: PrismaTx, ctx: RequestContext, projectId: string, listId: string): Promise<boolean> {
    const list = await RecipientListRepository.getById(db, ctx, listId);
    return list !== null && list.archivedAt === null && (list.projectId === null || list.projectId === projectId);
}

/** `POST /pm/checklist-records` (`pm_checklists.record`). */
export async function startChecklistRecord(ctx: RequestContext, input: StartChecklistRecordInput): Promise<ChecklistRecordData> {
    await assertCanRecordChecklists(ctx);
    const name = cleanName(input.name);
    const id = await runInPmContext(ctx, async (db) => {
        const v = await visibleProjects(ctx, db);
        const project = await ProjectRepository.getVisible(db, ctx, v, input.projectId);
        if (!project) throw notFound('Project not found');
        assertProjectWritable(project);
        const checklist = await ChecklistRepository.getById(db, ctx, input.checklistId);
        if (!checklist || (checklist.projectId !== null && checklist.projectId !== project.id)) throw notFound('Checklist not found');
        if (checklist.archivedAt) throw new ConflictError('The checklist is archived; restore it to start a checklist record.', { reason: 'CHECKLIST_ARCHIVED' });
        const version = await ChecklistRecordRepository.versionByNumber(db, ctx, checklist.id, checklist.currentVersionNumber);
        if (!version) throw notFound('Checklist not found');

        if (input.workItemId) {
            const item = await loadVisibleItem(db, ctx, v, input.workItemId);
            if (item.projectId !== project.id) throw badRequest('The work item belongs to another project.', { reason: 'WORK_ITEM_NOT_IN_PROJECT' });
        }
        let recipientListId: string | null;
        if (input.recipientListId === undefined) {
            recipientListId = checklist.recipientListId && (await usableList(db, ctx, project.id, checklist.recipientListId)) ? checklist.recipientListId : null;
        } else if (input.recipientListId === null) {
            recipientListId = null;
        } else {
            if (!(await usableList(db, ctx, project.id, input.recipientListId))) {
                throw badRequest('A checklist record names a live recipient list of the workspace or of its project.', { reason: 'RECIPIENT_LIST_NOT_USABLE' });
            }
            recipientListId = input.recipientListId;
        }
        if (input.supersedesChecklistRecordId && !(await ChecklistRecordRepository.completedOf(db, ctx, input.supersedesChecklistRecordId, checklist.id, project.id))) {
            throw badRequest('A checklist record corrects a completed checklist record of the same checklist and project.', { reason: 'SUPERSEDED_RECORD_INVALID' });
        }

        const sections = (await ChecklistRecordRepository.versionSections(db, ctx, version.id)).filter((s) => s.signOffRequired);
        const named = input.signers ?? {};
        const unknown = Object.keys(named).filter((key) => !sections.some((s) => s.sectionKey === key));
        if (unknown.length > 0) throw badRequest('A signer is named for a section that asks for no sign-off.', { reason: 'SIGNER_SECTION_UNKNOWN', sectionKeys: unknown });
        const eligible = await eligibleSigners(db, ctx, project.id, [...Object.values(named), ...sections.map((s) => s.defaultSignerUserId).filter((x): x is string => !!x)], true);
        const refused = Object.values(named).filter((userId) => !eligible.has(userId));
        if (refused.length > 0) await refuseSigner(db, ctx, refused);
        const signOffs = sections.map((s) => ({
            sectionId: s.id,
            sectionKey: s.sectionKey,
            signerUserId: named[s.sectionKey] ?? (s.defaultSignerUserId && eligible.has(s.defaultSignerUserId) ? s.defaultSignerUserId : null),
        }));
        const missing = signOffs.filter((s) => s.signerUserId === null).map((s) => s.sectionKey);
        if (missing.length > 0) throw badRequest('Name a signer for every section that asks for a sign-off.', { reason: 'SIGNER_REQUIRED', sectionKeys: missing });

        const row = await ChecklistRecordRepository.create(db, ctx, {
            projectId: project.id,
            checklistId: checklist.id,
            versionId: version.id,
            workItemId: input.workItemId ?? null,
            name,
            recipientListId,
            supersedesChecklistRecordId: input.supersedesChecklistRecordId ?? null,
        });
        await ChecklistRecordRepository.insertSignOffs(db, ctx, { id: row.id, projectId: project.id, version: row.version, versionId: version.id }, signOffs);
        await logEvent(db, ctx, {
            action: 'CHECKLIST_RECORD_STARTED',
            entityType: 'ChecklistRecord',
            entityId: row.id,
            details: 'A checklist record was started',
            detailsJson: { category: 'entity_lifecycle', entityName: 'ChecklistRecord', operation: 'created' },
            metadata: {
                checklistId: checklist.id,
                versionNumber: version.number,
                projectId: project.id,
                workItemId: input.workItemId ?? null,
                recipientListId,
                supersedesChecklistRecordId: input.supersedesChecklistRecordId ?? null,
                signerUserIds: signOffs.map((s) => s.signerUserId),
            },
        });
        recordChecklistEvent(db, ctx, 'CHECKLIST_RECORD_STARTED', { id: row.id, projectId: project.id, checklistId: checklist.id, workItemId: input.workItemId ?? null }, `${row.id}:started`, { versionNumber: version.number });
        return row.id;
    });
    return getChecklistRecord(ctx, id);
}

// ─── The record's own fields ───────────────────────────────────────────

export interface UpdateChecklistRecordInput {
    name?: string | null;
    recipientListId?: string | null;
}

/** `PUT /pm/checklist-records/:id` (`pm_checklists.record`; `If-Match` required). */
export async function updateChecklistRecord(ctx: RequestContext, id: string, input: UpdateChecklistRecordInput, expectedVersion?: number): Promise<ChecklistRecordData> {
    await assertCanRecordChecklists(ctx);
    if (expectedVersion === undefined) throw preconditionRequired();
    const name = input.name === undefined ? undefined : cleanName(input.name);
    await runInPmContext(ctx, async (db) => {
        const { header } = await openWrite(db, ctx, id);
        assertStarted(header);
        assertProjectWritable({ archivedAt: header.projectArchivedAt });
        if (header.version !== expectedVersion) throw versionConflict(header.version);
        if (input.recipientListId && !(await usableList(db, ctx, header.projectId, input.recipientListId))) {
            throw badRequest('A checklist record names a live recipient list of the workspace or of its project.', { reason: 'RECIPIENT_LIST_NOT_USABLE' });
        }
        const data = { ...(name !== undefined ? { name } : {}), ...(input.recipientListId !== undefined ? { recipientListId: input.recipientListId } : {}) };
        const changed = [...(name !== undefined && name !== header.name ? ['name'] : []), ...(input.recipientListId !== undefined && input.recipientListId !== header.recipientListId ? ['recipientListId'] : [])];
        if (changed.length === 0) return;
        if ((await ChecklistRecordRepository.updateStarted(db, ctx, noticed(header), data)) !== 1) throw versionConflict(header.version);
        await logEvent(db, ctx, {
            action: 'CHECKLIST_RECORD_UPDATED',
            entityType: 'ChecklistRecord',
            entityId: id,
            details: 'A checklist record was changed',
            detailsJson: { category: 'entity_lifecycle', entityName: 'ChecklistRecord', operation: 'updated', changedFields: changed },
            metadata: { recipientListId: input.recipientListId !== undefined ? input.recipientListId : header.recipientListId },
        });
    });
    return getChecklistRecord(ctx, id);
}

// ─── Results ────────────────────────────────────────────────────────────────

/** The failure item a Fail opens (through `createWorkItemInTx`): the fields a type's field set may ask for. */
export interface FailureItemInput {
    typeId: string;
    title: string;
    description?: ItemTextInput;
    priority?: WorkItemPriority;
    assigneeId?: string | null;
    labelIds?: string[];
    startDate?: string | null;
    dueDate?: string | null;
    milestoneId?: string | null;
    cycleId?: string | null;
    goalId?: string | null;
    waitingOnUserId?: string | null;
    estimatePoints?: number | null;
    estimateMinutes?: number | null;
    customFields?: Readonly<Record<string, unknown>>;
}

export interface RecordCheckResultInput {
    value: CheckResultValue;
    remark?: string | null;
    workItem?: { create: FailureItemInput } | { existingId: string };
}

/**
 * `PUT /pm/checklist-records/:id/results/:checkId` (`pm_checklists.record`;
 * a change names the result's version in `If-Match`, a first result none).
 * The ONLY writer of a result's content
 * (`tests/guards/pm-checklist-result-seam.test.ts`).
 */
export async function recordCheckResult(ctx: RequestContext, recordId: string, checkId: string, input: RecordCheckResultInput, expectedVersion?: number): Promise<CheckResultSaved> {
    await assertCanRecordChecklists(ctx);
    // A result is a person's own finding (Islestone's decision 478).
    assertActingAsPerson(ctx, 'Recording a check result');
    const creates = input.workItem !== undefined && 'create' in input.workItem;
    if (creates) await assertCanCreateWorkItem(ctx);
    if (input.workItem && input.value !== 'FAILED') throw badRequest('A work item is opened or linked only for a failed check.', { reason: 'WORK_ITEM_ONLY_ON_FAIL' });
    const remark = cleanText(input.remark, CHECK_REMARK_MAX, 'REMARK_TOO_LONG');
    const now = new Date();

    const write = (): Promise<CheckResultSaved> =>
        runInPmContext(ctx, async (db) => {
            const { v, header } = await openWrite(db, ctx, recordId);
            assertStarted(header);
            assertProjectWritable({ archivedAt: header.projectArchivedAt });
            const state = await loadState(db, ctx, header);
            const before = judge(state);
            const check = state.checks.find((c) => c.id === checkId);
            if (!check) throw notFound('Check not found');
            const section = before.judged.find((s) => s.id === check.sectionId)!;
            if (section.state === 'waiting') throw new ConflictError('An earlier section waits for its sign-off.', { reason: 'SECTION_NOT_OPEN' });
            if (section.state === 'signed') throw new ConflictError('This section is signed off; its results no longer change.', { reason: 'SECTION_SIGNED' });
            if (input.value === 'NOT_APPLICABLE' && !check.notApplicableAllowed) {
                throw badRequest('This check cannot be answered "not applicable".', { reason: 'NOT_APPLICABLE_REFUSED' });
            }
            const existing = before.liveByCheck.get(check.id) ?? null;
            // A change names the version it was based on; a check's first result names none.
            if (existing && expectedVersion === undefined) throw preconditionRequired();
            if (existing?.version !== expectedVersion) throw versionConflict(existing?.version ?? 0);

            let workItemId = existing?.workItemId ?? null;
            let workItemOpenedHere = existing?.workItemOpenedHere ?? false;
            let createdWorkItemId: string | null = null;
            if (input.workItem && 'create' in input.workItem) {
                const created = await createWorkItemInTx(
                    db,
                    ctx,
                    { ...input.workItem.create, projectId: header.projectId },
                    { ownRequest: true, metadata: { checklistRecordId: header.id, checklistCheckKey: check.checkKey } },
                );
                createdWorkItemId = created.id;
                workItemId = created.id;
                workItemOpenedHere = true;
            } else if (input.workItem) {
                const item = await loadVisibleItem(db, ctx, v, input.workItem.existingId);
                if (item.projectId !== header.projectId || item.stateCategory === 'DONE' || item.stateCategory === 'CANCELLED') {
                    throw badRequest('Link an open work item of the checklist record\'s project.', { reason: 'WORK_ITEM_NOT_USABLE' });
                }
                workItemId = item.id;
                workItemOpenedHere = false;
            }
            if (input.value === 'FAILED' && check.failNeedsWorkItem && workItemId === null) {
                throw badRequest('A failed result of this check needs a work item.', { reason: 'WORK_ITEM_REQUIRED' });
            }

            const data = { value: input.value, remark, workItemId, workItemOpenedHere, recordedAt: now };
            let row: CheckResultRow;
            if (existing) {
                if ((await ChecklistRecordRepository.updateResult(db, ctx, noticed(header), existing.id, existing.version, data)) !== 1) throw versionConflict(existing.version);
                row = { ...existing, ...data, recordedByUserId: ctx.userId, version: existing.version + 1 };
            } else {
                row = await ChecklistRecordRepository.insertResult(db, ctx, noticed(header), { checkId: check.id, ...data });
            }
            await logEvent(db, ctx, {
                action: 'CHECK_RESULT_RECORDED',
                entityType: 'CheckResult',
                entityId: row.id,
                details: 'A check result was recorded',
                detailsJson: { category: 'entity_lifecycle', entityName: 'CheckResult', operation: existing ? 'updated' : 'created' },
                metadata: {
                    recordId: header.id,
                    checkKey: check.checkKey,
                    value: input.value,
                    previousValue: existing?.value ?? null,
                    workItemId,
                    workItemOpenedHere,
                    hasRemark: remark !== null,
                },
            });
            recordChecklistEvent(db, ctx, 'CHECK_RESULT_RECORDED', header, `${row.id}:v${row.version}`, { checkKey: check.checkKey, result: input.value });
            ringSignOffs(db, ctx, newlyReady(before, judge({ ...state, results: [...state.results.filter((r) => r.id !== row.id), row] })));

            const refs = await itemRefs(db, ctx, v, [row.workItemId]);
            return { recordId: header.id, checkId: check.id, result: resultDataOf(state, check, row, refs), createdWorkItemId };
        });

    if (!creates) return write();
    // The failure item is numbered under its project's sequence row, so the write
    // waits its turn in that project's queue before it opens its transaction, as a
    // create does (Islestone's decision 174).
    const projectId = await runInPmReadContext(ctx, async (db) => (await ChecklistRecordRepository.header(db, ctx, await visibleProjects(ctx, db), recordId))?.projectId ?? null);
    if (!projectId) throw notFound('Checklist record not found');
    return inProjectSequenceQueue(ctx.tenantId, projectId, write);
}

// ─── Sign-offs ──────────────────────────────────────────────────────────────

/** `POST /pm/checklist-records/:id/sign-offs/:sectionId/sign` (`pm_checklists.view`): the named signer, a person. */
export async function signChecklistRecordSection(ctx: RequestContext, recordId: string, sectionId: string): Promise<ChecklistRecordData> {
    await assertCanReadChecklists(ctx);
    assertActingAsPerson(ctx, 'Signing off a section');
    const refused = await runInPmContext(ctx, async (db) => {
        const { header } = await openWrite(db, ctx, recordId);
        assertStarted(header);
        assertProjectWritable({ archivedAt: header.projectArchivedAt });
        const state = await loadState(db, ctx, header);
        const before = judge(state);
        const section = before.judged.find((s) => s.id === sectionId);
        if (!section?.signOff) throw notFound('Sign-off not found');
        if (section.signOff.signedAt) throw new ConflictError('This section is already signed off.', { reason: 'SECTION_SIGNED' });
        if (section.signOff.signerUserId !== ctx.userId) return true;
        if (section.state !== 'open') throw new ConflictError('An earlier section waits for its sign-off.', { reason: 'SECTION_NOT_OPEN' });
        if (!section.ready) {
            throw new ConflictError('This section is not ready to sign: a check has no result, or a result is incomplete.', {
                reason: 'SECTION_NOT_READY',
                checkIds: section.checks.filter((c) => c.result === null || resultGaps(c, c.result).length > 0).map((c) => c.id),
            });
        }
        const now = new Date();
        const resultsHash = sectionResultsHash(state, before, section.row);
        if ((await ChecklistRecordRepository.sign(db, ctx, noticed(header), section.signOff.id, now, resultsHash)) !== 1) {
            throw new ConflictError('This sign-off changed. Reload and try again.', { reason: 'VERSION_CONFLICT' });
        }
        await logEvent(db, ctx, {
            action: 'CHECKLIST_SECTION_SIGNED_OFF',
            entityType: 'ChecklistSignOff',
            entityId: section.signOff.id,
            details: 'A checklist section was signed off',
            detailsJson: { category: 'entity_lifecycle', entityName: 'ChecklistSignOff', operation: 'updated', changedFields: ['signedAt'] },
            metadata: { recordId: header.id, sectionKey: section.row.sectionKey, resultsHash },
        });
        recordChecklistEvent(db, ctx, 'CHECKLIST_SECTION_SIGNED', header, `${section.signOff.id}:signed`, { sectionKey: section.row.sectionKey, signerUserId: ctx.userId });
        // The sections after it may have waited for it alone.
        const signed = { ...section.signOff, signedByUserId: ctx.userId, signedAt: now, resultsHash };
        ringSignOffs(db, ctx, newlyReady(before, judge({ ...state, signOffs: state.signOffs.map((s) => (s.id === signed.id ? signed : s)) })));
        return false;
    });
    if (refused) await refusePm(ctx, 'ChecklistRecord', recordId, 'NOT_THE_SIGNER', 'Only the named signer can sign off this section.');
    return getChecklistRecord(ctx, recordId);
}

/**
 * After a file's check came back clean (A33d; Islestone's `ringSignOffsAfterEvidence`):
 * the section of the result it is evidence of may have waited for it alone, so its
 * signer is asked. Never throws: the check stands whatever becomes of the bell.
 */
export async function ringSignOffsAfterEvidence(ctx: RequestContext, storedFileId: string): Promise<void> {
    await runInPmContext(ctx, async (db) => {
        const [evidence] = (await FileRepository.attachmentsOfFile(db, ctx, storedFileId)).filter((a) => a.checkResultId !== null && a.deletedAt === null);
        const recordId = evidence?.checkResultId ? await ChecklistRecordRepository.recordOfResult(db, ctx, evidence.checkResultId) : null;
        const header = recordId === null ? null : await ChecklistRecordRepository.header(db, ctx, { kind: 'ALL' }, recordId);
        if (header?.status !== 'STARTED') return;
        const state = await loadState(db, ctx, header);
        const j = judge(state);
        const result = state.results.find((r) => r.id === evidence!.checkResultId && r.removedInVersionNumber === null);
        const check = state.checks.find((c) => c.id === result?.checkId);
        const signOff = j.judged.find((s) => s.id === check?.sectionId)?.signOff;
        if (signOff && readySignOffIds(j).includes(signOff.id)) ringSignOffs(db, ctx, [signOff.id], true);
    }).catch((err: unknown) => {
        logger.warn("the signer of a checked file's section was not asked", { component: 'pm-checklists', storedFileId, error: err instanceof Error ? err.name : 'unknown' });
    });
}

/** `PUT /pm/checklist-records/:id/sign-offs/:sectionId` (`pm_checklists.record`): the starter or an admin names the signer. */
export async function nameChecklistRecordSigner(ctx: RequestContext, recordId: string, sectionId: string, signerUserId: string): Promise<ChecklistRecordData> {
    await assertCanRecordChecklists(ctx);
    assertActingAsPerson(ctx, 'Naming a signer');
    const refused = await runInPmContext(ctx, async (db) => {
        const { header } = await openWrite(db, ctx, recordId);
        if (!mayManageChecklistRecord(ctx, header)) return true;
        assertStarted(header);
        assertProjectWritable({ archivedAt: header.projectArchivedAt });
        const state = await loadState(db, ctx, header);
        const j = judge(state);
        const section = j.judged.find((s) => s.id === sectionId);
        if (!section?.signOff) throw notFound('Sign-off not found');
        if (section.signOff.signedAt) throw new ConflictError('This section is already signed off.', { reason: 'SECTION_SIGNED' });
        if (!(await eligibleSigners(db, ctx, header.projectId, [signerUserId], true)).has(signerUserId)) await refuseSigner(db, ctx, [signerUserId]);
        if (section.signOff.signerUserId === signerUserId) return false;
        if ((await ChecklistRecordRepository.setSigner(db, ctx, noticed(header), section.signOff.id, signerUserId)) !== 1) {
            throw new ConflictError('This sign-off changed. Reload and try again.', { reason: 'VERSION_CONFLICT' });
        }
        await logEvent(db, ctx, {
            action: 'CHECKLIST_SIGNER_NAMED',
            entityType: 'ChecklistSignOff',
            entityId: section.signOff.id,
            details: 'A signer was named for a checklist section',
            detailsJson: { category: 'entity_lifecycle', entityName: 'ChecklistSignOff', operation: 'updated', changedFields: ['signerUserId'] },
            metadata: { recordId: header.id, sectionKey: section.row.sectionKey, signerUserId, previousSignerUserId: section.signOff.signerUserId },
        });
        if (section.state === 'open' && section.ready) ringSignOffs(db, ctx, [section.signOff.id]);
        return false;
    });
    if (refused) await refusePm(ctx, 'ChecklistRecord', recordId, 'RECORD_MANAGE_NOT_PERMITTED', 'Only the person who started the checklist record or an administrator of the module can name a signer.');
    return getChecklistRecord(ctx, recordId);
}

/**
 * Inside a member's removal (`member-removal.ts`): their name leaves every sign-off
 * still to be given on a Started record, one audit entry by count. A sign-off they
 * gave stays as they gave it. Run after the membership's lock, which naming a signer
 * waits for, so nobody is named between. Whoever may name another is told once the
 * removal has committed (`tellSignOffsWithoutSigner`). Answers how many were cleared.
 */
export async function clearSignOffsOfRemovedMemberInTx(db: PrismaTx, ctx: RequestContext, membershipId: string, userId: string): Promise<number> {
    const cleared = await ChecklistRecordRepository.clearSignerOf(db, ctx, userId);
    if (cleared.length === 0) return 0;
    await logEvent(db, ctx, {
        action: 'CHECKLIST_SIGNERS_CLEARED_ON_MEMBER_REMOVAL',
        entityType: 'TenantMembership',
        entityId: membershipId,
        details: `Cleared ${cleared.length} checklist sign-off(s) of a member being removed`,
        detailsJson: { category: 'entity_lifecycle', entityName: 'ChecklistSignOff', operation: 'updated', changedFields: ['signerUserId'] },
        // The person, by id only (#5950).
        metadata: { targetUserId: userId, clearedCount: cleared.length, recordIds: [...new Set(cleared.map((c) => c.recordId))].slice(0, 50) },
    });
    return cleared.length;
}

// ─── The move onto a newer version ──────────────────────────────────────────

function moveVersionOf(sections: readonly ChecklistRecordSectionRow[], checks: readonly ChecklistRecordCheckRow[]): MoveVersion {
    return {
        sections: sections.map((s) => ({
            id: s.id,
            sectionKey: s.sectionKey,
            signOffRequired: s.signOffRequired,
            contentHash: s.contentHash,
            defaultSignerUserId: s.defaultSignerUserId,
            checks: checks.filter((c) => c.sectionId === s.id).map((c) => ({ id: c.id, checkKey: c.checkKey, evidenceRequired: c.evidenceRequired, failNeedsWorkItem: c.failNeedsWorkItem, notApplicableAllowed: c.notApplicableAllowed })),
        })),
    };
}

interface PlannedMove {
    plan: MovePlan;
    state: State;
    to: { id: string; number: number; sections: ChecklistRecordSectionRow[]; checks: ChecklistRecordCheckRow[] };
}

/** `lock` holds the signers' memberships for the move; the preview runs in a read-only transaction and takes no lock. */
async function planMove(db: PrismaTx, ctx: RequestContext, header: ChecklistRecordHeader, toNumber: number, namedSigners: Readonly<Record<string, string>>, lock: boolean): Promise<PlannedMove> {
    if (!Number.isInteger(toNumber) || toNumber <= header.versionNumber) {
        throw badRequest('A checklist record moves only onto a newer version of its checklist.', { reason: 'NOT_A_NEWER_VERSION' });
    }
    if (toNumber !== header.checklistCurrentVersionNumber) {
        throw new ConflictError('The checklist has a newer version than the one named. Reload and look again.', {
            reason: 'CHECKLIST_VERSION_CHANGED',
            currentVersionNumber: header.checklistCurrentVersionNumber,
        });
    }
    const version = await ChecklistRecordRepository.versionByNumber(db, ctx, header.checklistId, toNumber);
    if (!version) throw notFound('Checklist version not found');
    const [state, sections, checks] = await Promise.all([
        loadState(db, ctx, header),
        ChecklistRecordRepository.versionSections(db, ctx, version.id),
        ChecklistRecordRepository.versionChecks(db, ctx, version.id),
    ]);
    const unknown = Object.keys(namedSigners).filter((key) => !sections.some((s) => s.sectionKey === key && s.signOffRequired));
    if (unknown.length > 0) throw badRequest('A signer is named for a section that asks for no sign-off.', { reason: 'SIGNER_SECTION_UNKNOWN', sectionKeys: unknown });
    const eligible = await eligibleSigners(db, ctx, header.projectId, [
        ...Object.values(namedSigners),
        ...state.signOffs.map((s) => s.signerUserId).filter((x): x is string => !!x),
        ...sections.map((s) => s.defaultSignerUserId).filter((x): x is string => !!x),
    ], lock);
    const refused = Object.values(namedSigners).filter((userId) => !eligible.has(userId));
    if (refused.length > 0) await refuseSigner(db, ctx, refused);
    const plan = planChecklistRecordMove({
        from: moveVersionOf(state.sections, state.checks),
        to: moveVersionOf(sections, checks),
        results: state.results
            .filter((r) => r.removedInVersionNumber === null)
            .map((r) => ({ id: r.id, checkId: r.checkId, value: r.value, hasWorkItem: r.workItemId !== null, evidence: state.evidence.counts.get(r.id) ?? NO_EVIDENCE })),
        signOffs: state.signOffs.map((s) => ({ id: s.id, sectionId: s.sectionId, signerUserId: s.signerUserId, signed: s.signedAt !== null })),
        namedSigners,
        eligibleSignerIds: eligible,
    });
    return { plan, state, to: { id: version.id, number: version.number, sections, checks } };
}

/** `GET /pm/checklist-records/:id/move-preview?to=N` (`pm_checklists.record`): what a move would do; nothing is written. */
export async function previewChecklistRecordMove(ctx: RequestContext, recordId: string, toNumber: number): Promise<MovePreviewData> {
    await assertCanRecordChecklists(ctx);
    return runInPmReadContext(ctx, async (db) => {
        const header = await ChecklistRecordRepository.header(db, ctx, await visibleProjects(ctx, db), recordId);
        if (!header) throw notFound('Checklist record not found');
        assertStarted(header);
        const { plan, state, to } = await planMove(db, ctx, header, toNumber, {}, false);
        const newCheck = new Map(to.checks.map((c) => [c.id, c]));
        const oldCheck = new Map(state.checks.map((c) => [c.id, c]));
        const result = new Map(state.results.map((r) => [r.id, r]));
        const sectionByKey = new Map(to.sections.map((s) => [s.sectionKey, s]));
        const oldSectionByKey = new Map(state.sections.map((s) => [s.sectionKey, s]));
        const title = (key: string) => sectionByKey.get(key)?.title ?? oldSectionByKey.get(key)?.title ?? '';
        return {
            fromVersionNumber: header.versionNumber,
            toVersionNumber: to.number,
            carried: plan.carried.length,
            newChecks: plan.newCheckIds.map((id) => ({ checkId: id, title: newCheck.get(id)?.title ?? '' })),
            removed: plan.removed.map((r) => ({ resultId: r.resultId, title: oldCheck.get(r.checkId)?.title ?? '', value: result.get(r.resultId)!.value })),
            needsNewAnswer: plan.needsNewAnswer.map((n) => ({ checkId: n.toCheckId, title: newCheck.get(n.toCheckId)?.title ?? '', gaps: n.gaps })),
            signOffs: {
                carried: plan.signOffs.filter((s) => s.carriedFromSignOffId !== null).map((s) => ({ sectionKey: s.sectionKey, title: title(s.sectionKey) })),
                withdrawn: plan.withdrawn.map((w) => ({ sectionKey: w.sectionKey, title: title(w.sectionKey), signerUserId: w.signerUserId })),
                signerRequired: plan.signerRequired.map((key) => ({ sectionKey: key, title: title(key) })),
            },
            people: await peopleOf(db, ctx, plan.withdrawn.map((w) => w.signerUserId)),
        };
    });
}

export interface MoveChecklistRecordInput {
    toVersionNumber: number;
    /** Said when the preview showed sign-offs the move withdraws. */
    withdrawSignOffs?: boolean;
    /** A signer per section the move leaves without one, by section key. */
    signers?: Readonly<Record<string, string>>;
}

/**
 * `POST /pm/checklist-records/:id/move` (`pm_checklists.record`; `If-Match`
 * required): a person, the starter or a workspace admin. The ONLY caller of
 * the move marker (`tests/guards/pm-checklist-result-seam.test.ts`).
 */
export async function moveChecklistRecordToVersion(ctx: RequestContext, recordId: string, input: MoveChecklistRecordInput, expectedVersion?: number): Promise<ChecklistRecordData> {
    await assertCanRecordChecklists(ctx);
    assertActingAsPerson(ctx, 'Moving a checklist record onto a newer version');
    if (expectedVersion === undefined) throw preconditionRequired();
    const refused = await runInPmContext(ctx, async (db) => {
        const { header } = await openWrite(db, ctx, recordId);
        if (!mayManageChecklistRecord(ctx, header)) return true;
        assertStarted(header);
        assertProjectWritable({ archivedAt: header.projectArchivedAt });
        if (header.version !== expectedVersion) throw versionConflict(header.version);
        const { plan, state, to } = await planMove(db, ctx, header, input.toVersionNumber, input.signers ?? {}, true);
        if (plan.withdrawn.length > 0 && input.withdrawSignOffs !== true) {
            throw new ConflictError('This move withdraws sign-offs already given. Confirm it to go on.', {
                reason: 'SIGN_OFF_WOULD_BE_WITHDRAWN',
                sectionKeys: plan.withdrawn.map((w) => w.sectionKey),
            });
        }
        if (plan.signerRequired.length > 0) {
            throw badRequest('Name a signer for every section that asks for a sign-off.', { reason: 'SIGNER_REQUIRED', sectionKeys: plan.signerRequired });
        }
        const now = new Date();
        const w = noticed(header);
        const moved = { ...w, version: header.version + 1, versionId: to.id };
        await ChecklistRecordRepository.setMoveMarker(db, header.id);
        if ((await ChecklistRecordRepository.updateStarted(db, ctx, w, { versionId: to.id })) !== 1) throw versionConflict(header.version);
        await ChecklistRecordRepository.supersedeSignOffs(db, ctx, moved, plan.supersededSignOffIds, now);
        await ChecklistRecordRepository.markResultsRemoved(db, ctx, moved, plan.removed.map((r) => r.resultId), to.number);
        await ChecklistRecordRepository.repointResults(db, ctx, moved, to.id, plan.carried);
        const old = new Map(state.signOffs.map((s) => [s.id, s]));
        await ChecklistRecordRepository.insertSignOffs(
            db,
            ctx,
            moved,
            plan.signOffs.map((s) => {
                const from = s.carriedFromSignOffId ? old.get(s.carriedFromSignOffId) : undefined;
                return {
                    sectionId: s.sectionId,
                    signerUserId: s.signerUserId,
                    ...(from?.signedAt && from.signedByUserId && from.resultsHash
                        ? { carried: { fromSignOffId: from.id, signedByUserId: from.signedByUserId, signedAt: from.signedAt, resultsHash: from.resultsHash } }
                        : {}),
                };
            }),
        );
        await logEvent(db, ctx, {
            action: 'CHECKLIST_RECORD_MOVED',
            entityType: 'ChecklistRecord',
            entityId: header.id,
            details: 'A checklist record was moved onto a newer version',
            detailsJson: { category: 'entity_lifecycle', entityName: 'ChecklistRecord', operation: 'updated', changedFields: ['versionId'] },
            metadata: {
                fromVersionNumber: header.versionNumber,
                toVersionNumber: to.number,
                carriedResultIds: plan.carried.map((c) => c.resultId),
                removedResultIds: plan.removed.map((r) => r.resultId),
                needsNewAnswerResultIds: plan.needsNewAnswer.map((n) => n.resultId),
                carriedSignOffIds: plan.signOffs.map((s) => s.carriedFromSignOffId).filter((x): x is string => x !== null),
                withdrawnSignOffIds: plan.withdrawn.map((x) => x.signOffId),
                newCheckCount: plan.newCheckIds.length,
            },
        });
        recordChecklistEvent(db, ctx, 'CHECKLIST_RECORD_MOVED', header, `${header.id}:moved:${to.number}`, { fromVersionNumber: header.versionNumber, toVersionNumber: to.number });
        // The move wrote every sign-off anew: one it put back in front of its signer rings again once its section is ready.
        ringSignOffs(db, ctx, readySignOffIds(judge(await loadState(db, ctx, { id: header.id, versionId: to.id }))));
        return false;
    });
    if (refused) await refusePm(ctx, 'ChecklistRecord', recordId, 'RECORD_MANAGE_NOT_PERMITTED', 'Only the person who started the checklist record or an administrator of the module can move it onto a newer version.');
    return getChecklistRecord(ctx, recordId);
}

// ─── Completion and cancel ──────────────────────────────────────────────────

/** `POST /pm/checklist-records/:id/complete` (`pm_checklists.record`; `If-Match` required): a person. Zero is never complete. */
export async function completeChecklistRecord(ctx: RequestContext, recordId: string, expectedVersion?: number): Promise<ChecklistRecordData> {
    await assertCanRecordChecklists(ctx);
    assertActingAsPerson(ctx, 'Completing a checklist record');
    if (expectedVersion === undefined) throw preconditionRequired();
    await runInPmContext(ctx, async (db) => {
        const { header } = await openWrite(db, ctx, recordId);
        assertStarted(header);
        assertProjectWritable({ archivedAt: header.projectArchivedAt });
        if (header.version !== expectedVersion) throw versionConflict(header.version);
        const state = await loadState(db, ctx, header);
        const j = judge(state);
        if (j.problems.length > 0) {
            throw new ConflictError('The checklist record cannot be completed yet.', { reason: j.problems[0]!.reason, problems: j.problems });
        }
        const keyOf = new Map(state.checks.map((c) => [c.id, c.checkKey]));
        const removedRows = state.results.filter((r) => r.removedInVersionNumber !== null);
        const removedChecks = new Map((await ChecklistRecordRepository.checksByIds(db, ctx, removedRows.map((r) => r.checkId))).map((c) => [c.id, c.checkKey]));
        const sectionKey = new Map(state.sections.map((s) => [s.id, s.sectionKey]));
        const contentHash = sha256Hex(
            canonicalChecklistRecord({
                versionId: header.versionId,
                versionContentHash: header.versionContentHash,
                results: [...j.liveByCheck.values()].map((r) => canonicalResultOf(state, keyOf.get(r.checkId)!, r)),
                removed: removedRows.map((r) => ({ resultId: r.id, removedInVersionNumber: r.removedInVersionNumber!, result: canonicalResultOf(state, removedChecks.get(r.checkId) ?? r.checkId, r) })),
                signOffs: state.signOffs
                    .filter((s) => s.signedAt && s.signedByUserId && s.resultsHash)
                    .map((s) => ({ sectionKey: sectionKey.get(s.sectionId) ?? s.sectionId, signedByUserId: s.signedByUserId!, signedAt: s.signedAt!.toISOString(), resultsHash: s.resultsHash! })),
            }),
        );
        const now = new Date();
        if ((await ChecklistRecordRepository.updateStarted(db, ctx, noticed(header), { status: 'COMPLETED', completedByUserId: ctx.userId, completedAt: now, contentHash })) !== 1) {
            throw versionConflict(header.version);
        }
        await logEvent(db, ctx, {
            action: 'CHECKLIST_RECORD_COMPLETED',
            entityType: 'ChecklistRecord',
            entityId: header.id,
            details: 'A checklist record was completed',
            detailsJson: { category: 'status_change', entityName: 'ChecklistRecord', fromStatus: 'STARTED', toStatus: 'COMPLETED' },
            metadata: { checklistId: header.checklistId, versionNumber: header.versionNumber, contentHash, checks: state.checks.length, signOffs: state.signOffs.length },
        });
        recordChecklistEvent(db, ctx, 'CHECKLIST_RECORD_COMPLETED', header, `${header.id}:completed`, {});
    });
    await afterRecordCompleted(ctx.tenantId, recordId);
    return getChecklistRecord(ctx, recordId);
}

/** `POST /pm/checklist-records/:id/cancel` (`pm_checklists.record`; `If-Match` required): the starter or a workspace admin. */
export async function cancelChecklistRecord(ctx: RequestContext, recordId: string, input: { reason?: string | null }, expectedVersion?: number): Promise<ChecklistRecordData> {
    await assertCanRecordChecklists(ctx);
    assertActingAsPerson(ctx, 'Cancelling a checklist record');
    if (expectedVersion === undefined) throw preconditionRequired();
    const reason = cleanText(input.reason, RECORD_CANCEL_REASON_MAX, 'CANCEL_REASON_TOO_LONG');
    const refused = await runInPmContext(ctx, async (db) => {
        const { header } = await openWrite(db, ctx, recordId);
        if (!mayManageChecklistRecord(ctx, header)) return true;
        assertStarted(header);
        if (header.version !== expectedVersion) throw versionConflict(header.version);
        if ((await ChecklistRecordRepository.updateStarted(db, ctx, noticed(header), { status: 'CANCELLED', cancelledByUserId: ctx.userId, cancelledAt: new Date(), cancelReasonText: reason })) !== 1) {
            throw versionConflict(header.version);
        }
        await logEvent(db, ctx, {
            action: 'CHECKLIST_RECORD_CANCELLED',
            entityType: 'ChecklistRecord',
            entityId: header.id,
            details: 'A checklist record was cancelled',
            detailsJson: { category: 'status_change', entityName: 'ChecklistRecord', fromStatus: 'STARTED', toStatus: 'CANCELLED' },
            metadata: { checklistId: header.checklistId, versionNumber: header.versionNumber, hasReason: reason !== null },
        });
        recordChecklistEvent(db, ctx, 'CHECKLIST_RECORD_CANCELLED', header, `${header.id}:cancelled`, {});
        return false;
    });
    if (refused) await refusePm(ctx, 'ChecklistRecord', recordId, 'RECORD_MANAGE_NOT_PERMITTED', 'Only the person who started the checklist record or an administrator of the module can cancel it.');
    return getChecklistRecord(ctx, recordId);
}
