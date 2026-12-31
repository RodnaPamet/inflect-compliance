/**
 * A CUT-OFF TEST (Infleqt Audit 7e, part 2): were the receipts and issues near the period
 * end booked on the side of it where the goods really moved? The rules are
 * `lib/audit-inventory/cutoff.ts`'s; this makes a test, shows its documents, records what
 * the auditor read of each, and concludes and reviews it:
 *
 *   - A test freezes its window and what was in scope when it was made, so its figures
 *     stand after the client's rows are removed.
 *   - The number of lines and the value of a document are read from the file by the
 *     server in the transaction that records the check, never taken from the request.
 *   - A check is only added; a correction is the next ordinal, and the last one counts.
 *   - What the test comes to is worked out on every read, and stored only in what a
 *     conclusion was given on.
 *   - The program concludes nothing. Another person reviews.
 *
 * Fieldwork, while the audit is planned or in progress; a review asks for
 * `audits.manage`. Audit edition only.
 */
import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { NOT_IN_EDITION } from '@/lib/edition/edition';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { isAuditReadOnly } from '@/lib/audit-lifecycle';
import { canonicalJson } from '@/lib/canonical-json';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { toMillionths } from '@/lib/audit-datasets/kinds';
import type { NotEnough } from '@/lib/audit-datasets/column-uses';
import { isRunningDataset } from '@/lib/audit-datasets/statuses';
import { REASON_MAX, readQuantity } from '@/lib/audit-inventory/count';
import { CONCLUSION_MAX, SIGN_OFFS_PER_COUNT } from '@/lib/audit-inventory/results';
import {
    CUTOFF_CHECKS_MAX,
    CUTOFF_CHECKS_PER_DOCUMENT,
    CUTOFF_FLOWS,
    CUTOFF_FORMULA_VERSION,
    CUTOFF_NOTE_MAX,
    CUTOFF_PAGE,
    CUTOFF_SIDES,
    CUTOFF_TESTS_PER_AUDIT,
    cutoffFiguresOf,
    judgeCheck,
    lastChecks,
    missingNumbers,
    sideOf,
    windowOf,
    windowRefusal,
    type CutoffCheck,
    type CutoffFigures,
    type CutoffFlow,
    type CutoffOutcome,
    type CutoffSide,
    type CutoffWarning,
    type InScope,
} from '@/lib/audit-inventory/cutoff';
import { assertCanReadInventory, assertCanRecordInventory, assertCanReviewInventory, mayRecordInventory, mayReviewInventory } from '../policies/audit-inventory.policies';
import { AuditInventoryReadRepository, type DatasetForInventory } from '../repositories/AuditInventoryReadRepository';
import { AuditInventoryCountRepository } from '../repositories/AuditInventoryCountRepository';
import { AuditInventoryCutoffRepository, CUTOFF_TESTS_READ, type StoredCutoffCheck, type StoredCutoffTest } from '../repositories/AuditInventoryCutoffRepository';
import { AuditInventoryJudgementRepository, type StoredSignOff } from '../repositories/AuditInventoryJudgementRepository';
import { AuditRepository } from '../repositories/AuditRepository';
import type { DocumentRow } from '../repositories/AuditInventoryCutoffSql';
import { logEvent } from '../events/audit';
import { factsOf } from '../services/audit-inventory-facts';
import { keyReused } from '../services/audit-inventory-hold';
import { cleanOrNull, peopleNamed, type Person } from '../services/audit-inventory-records';
import { signOffStanding } from '../services/audit-inventory-sign-off';
import type { ConcludeInventoryCountInput, CutoffDocumentsQuery, CutoffNumberQuery, MakeCutoffTestInput, RecordCutoffCheckInput, ReviewInventoryCountInput, SetInventoryRunAsideInput } from '../schemas/audit-inventory.schemas';
import type { RequestContext } from '../types';
import { readAudit, whyNoRows } from './audit-inventory-runs';

async function assertInEdition(ctx: RequestContext): Promise<void> {
    if ((await readTenantEdition({ tenantId: ctx.tenantId })) !== 'AUDIT') {
        throw forbidden(NOT_IN_EDITION, { reason: NOT_IN_EDITION });
    }
}

const isoDay = (day: Date | null) => day && day.toISOString().slice(0, 10);
const textOf = (value: Prisma.Decimal | null) => (value === null ? null : value.toFixed());
const ZERO = BigInt(0);

// ─── What is shown ───

/** What a conclusion was given on, as it read then. Amounts as text. */
export type CutoffFiguresThen = CutoffFigures & { currency: string | null; periodEndOn: string; fromOn: string; toOn: string; warnings: CutoffWarning[] };

export interface CutoffConclusionView {
    ordinal: number;
    text: string;
    by: Person;
    at: string;
    review: { by: Person; at: string } | null;
    figures: CutoffFiguresThen;
}

/** What the auditor read of one document, the last check. */
export interface CutoffCheckView {
    ordinal: number;
    docNo: string;
    flow: CutoffFlow;
    bookedOn: string | null;
    lineCount: number | null;
    bookedValue: string | null;
    wrongValue: string | null;
    severalDocuments: boolean;
    movedOn: string | null;
    notProduced: boolean;
    note: string | null;
    outcome: CutoffOutcome;
    /** With its sign. Null: an error of which no value is known. */
    correction: string | null;
    isError: boolean;
    recordedBy: Person;
    recordedAt: string;
}

/** A last document noted at the count, and whether the file has it. */
export interface LastDocumentAtCount {
    flow: CutoffFlow;
    docNo: string;
    place: string;
    /** The days the file booked it on. Empty: it is not in the file. Null: the rows cannot be read. */
    bookedOn: string[] | null;
}

export interface CutoffTestView {
    id: string;
    number: number;
    audit: { id: string; title: string; status: string };
    dataset: { id: string; label: string; deleted: boolean; linesRemoved: boolean };
    currency: string | null;
    periodEndOn: string;
    fromOn: string;
    toOn: string;
    count: { id: string; number: number; label: string; countedOn: string } | null;
    inScope: InScope;
    figures: CutoffFigures;
    warnings: CutoffWarning[];
    linesWithoutNumber: number;
    linesWithoutNumberValue: string | null;
    lastDayInFile: string | null;
    /** Whether the file's documents can still be read. Its figures stand either way. */
    documentsReadable: boolean;
    /** Checks of documents nobody booked, the last of each. */
    notBooked: CutoffCheckView[];
    lastDocuments: LastDocumentAtCount[];
    /** Numbers missing from a run of whole numbers, by way. Null: there are none to look at, or too many. */
    missingNumbers: Record<CutoffFlow, string[] | null>;
    closed: boolean;
    setAside: { at: string; by: Person; code: string; note: string | null } | null;
    madeBy: Person;
    madeAt: string;
    /** The newest first. */
    conclusions: CutoffConclusionView[];
    /** Something was recorded since the last conclusion. */
    conclusionOutOfDate: boolean;
    /** SHA-256 of everything recorded in the test. A conclusion names it. */
    standsOn: string;
    lastSignOff: number;
    can: { record: boolean; review: boolean; setAside: boolean };
}

export interface CutoffTestSummary {
    id: string;
    number: number;
    datasetLabel: string;
    periodEndOn: string;
    fromOn: string;
    toOn: string;
    documents: number;
    checked: number;
    errors: number;
    net: string;
    currency: string | null;
    setAside: boolean;
    /** As a count's and a run's, for the list to say where it stands. */
    conclusion: null | { outOfDate: boolean; reviewed: null | { at: string } };
    madeAt: string;
}

export interface CutoffDatasetChoice {
    datasetId: string;
    label: string;
    rows: number;
    periodStart: string | null;
    periodEnd: string;
    /** Null: a test can be made with it. */
    why: NotEnough | null;
}

export interface CutoffTestsView {
    audit: { id: string; title: string; status: string };
    closed: boolean;
    tests: CutoffTestSummary[];
    choices: {
        movements: CutoffDatasetChoice[];
        /** The days of the audit's stock lists, the newest first: a period end to propose. */
        listDays: string[];
        counts: Array<{ countId: string; number: number; label: string; countedOn: string; setAside: boolean }>;
    };
    can: { make: boolean };
}

export interface CutoffDocumentView extends DocumentRow {
    side: CutoffSide;
    /** The last check, and how many there are. */
    check: CutoffCheckView | null;
    checks: number;
}

export interface CutoffDocumentsPageView {
    documents: CutoffDocumentView[];
    nextAfter: string | null;
    /** Why there are none to show: the rows were removed, or the file is gone. */
    unreadable: NotEnough | null;
}

function checkFacts(check: StoredCutoffCheck): CutoffCheck {
    return {
        docNo: check.docNo,
        flow: check.flow as CutoffFlow,
        bookedOn: isoDay(check.bookedOn),
        lineCount: check.lineCount,
        bookedValue: textOf(check.bookedValue),
        wrongValue: textOf(check.wrongValue),
        severalDocuments: check.severalDocuments,
        movedOn: isoDay(check.movedOn),
        notProduced: check.notProduced,
    };
}

function toCheckView(check: StoredCutoffCheck, periodEnd: string, named: (id: string) => Person): CutoffCheckView {
    const facts = checkFacts(check);
    return { ...facts, ordinal: check.ordinal, note: check.cutoffNote, ...judgeCheck(facts, periodEnd), recordedBy: named(check.recordedByUserId), recordedAt: check.recordedAt.toISOString() };
}

const inScopeOf = (test: StoredCutoffTest) => test.inScope as unknown as InScope;

/** SHA-256 of everything recorded in a test: what a conclusion stands on. */
function standsOnOf(test: StoredCutoffTest, checks: readonly StoredCutoffCheck[]): string {
    const recorded = {
        test: { id: test.id, formulaVersion: test.formulaVersion, datasetHash: test.datasetHash, periodEndOn: isoDay(test.periodEndOn), fromOn: isoDay(test.fromOn), toOn: isoDay(test.toOn), inScope: test.inScope, setAside: test.setAsideAt !== null },
        checks: checks.map((check) => ({ id: check.id, ...checkFacts(check), ordinal: check.ordinal, note: check.cutoffNote })),
    };
    return createHash('sha256').update(canonicalJson(recorded)).digest('hex');
}

async function readChecks(db: PrismaTx, ctx: RequestContext, testId: string): Promise<StoredCutoffCheck[]> {
    const checks = await AuditInventoryCutoffRepository.checks(db, ctx, testId);
    if (checks.length > CUTOFF_CHECKS_MAX) throw new ConflictError(`A cut-off test holds up to ${CUTOFF_CHECKS_MAX} checks.`, { reason: 'CHECKS_MAX', max: CUTOFF_CHECKS_MAX });
    return checks;
}

/** Why the file's lines cannot be read now, or null. */
const whyUnreadable = (dataset: DatasetForInventory | null): NotEnough | null => (dataset === null || dataset.status === 'DELETED' ? 'DATASET_NOT_COMPLETE' : whyNoRows(dataset));

async function lastDocumentsOf(db: PrismaTx, ctx: RequestContext, test: StoredCutoffTest, readable: boolean): Promise<LastDocumentAtCount[]> {
    if (test.countId === null) return [];
    const places = await AuditInventoryCountRepository.placeRecords(db, ctx, test.countId);
    // The last record of each place counts; places come ordinal descending.
    const lastOf = new Map<string, (typeof places)[number]>();
    for (const record of places) if (!lastOf.has(record.place)) lastOf.set(record.place, record);
    const noted: Array<{ flow: CutoffFlow; docNo: string; place: string }> = [];
    for (const record of lastOf.values()) {
        if (record.lastReceiptNo) noted.push({ flow: 'IN', docNo: record.lastReceiptNo, place: record.place });
        if (record.lastIssueNo) noted.push({ flow: 'OUT', docNo: record.lastIssueNo, place: record.place });
    }
    const found: LastDocumentAtCount[] = [];
    for (const one of noted) {
        if (!readable) {
            found.push({ ...one, bookedOn: null });
            continue;
        }
        const { rows } = await AuditInventoryReadRepository.cutoffDocumentsOfNumber(db, ctx, { datasetId: test.datasetId, docNo: one.docNo, flow: one.flow });
        found.push({ ...one, bookedOn: rows.map(({ bookedOn }) => bookedOn) });
    }
    return found;
}

function toConclusion(one: StoredSignOff, after: readonly StoredSignOff[], named: (id: string) => Person): CutoffConclusionView {
    // Of this one, never of one before or after it.
    const next = after[0];
    return {
        ordinal: one.ordinal,
        text: one.inventoryConclusion!,
        by: named(one.concludedByUserId),
        at: one.signedAt.toISOString(),
        review: next?.step === 'REVIEWED' ? { by: named(next.reviewedByUserId!), at: next.signedAt.toISOString() } : null,
        figures: one.figures as unknown as CutoffFiguresThen,
    };
}

async function toTestView(db: PrismaTx, ctx: RequestContext, test: StoredCutoffTest): Promise<CutoffTestView> {
    const audit = await readAudit(db, ctx, test.auditId);
    const [dataset, files, checks, signOffs] = await Promise.all([
        AuditInventoryReadRepository.get(db, ctx, test.datasetId),
        AuditInventoryReadRepository.namesOf(db, ctx, [test.datasetId]),
        readChecks(db, ctx, test.id),
        AuditInventoryJudgementRepository.signOffsOfCutoff(db, ctx, test.id),
    ]);
    const name = files.get(test.datasetId);
    const periodEnd = isoDay(test.periodEndOn)!;
    const readable = whyUnreadable(dataset) === null;
    const facts = checks.map(checkFacts);
    const standsOn = standsOnOf(test, checks);
    const { conclusion, outOfDate, review } = signOffStanding(signOffs, standsOn);
    const count = test.countId === null ? null : await AuditInventoryCountRepository.get(db, ctx, test.countId);
    const missing: Record<CutoffFlow, string[] | null> = { IN: null, OUT: null };
    if (readable) {
        for (const flow of CUTOFF_FLOWS) {
            const numbers = await AuditInventoryReadRepository.cutoffNumbers(db, ctx, { datasetId: test.datasetId, from: isoDay(test.fromOn)!, to: isoDay(test.toOn)!, flow });
            missing[flow] = numbers === null ? null : missingNumbers(numbers);
        }
    }
    const closed = isAuditReadOnly(audit.status);
    const open = !closed && test.setAsideAt === null;
    const named = await peopleNamed(db, [test.createdByUserId, test.setAsideByUserId, ...signOffs.flatMap(({ concludedByUserId, reviewedByUserId }) => [concludedByUserId, reviewedByUserId]), ...checks.filter(({ bookedOn }) => bookedOn === null).map(({ recordedByUserId }) => recordedByUserId)]);
    return {
        id: test.id,
        number: test.number,
        audit,
        dataset: { id: test.datasetId, label: name?.label ?? '', deleted: name?.deleted ?? true, linesRemoved: name?.linesRemovedAt != null },
        currency: test.currency,
        periodEndOn: periodEnd,
        fromOn: isoDay(test.fromOn)!,
        toOn: isoDay(test.toOn)!,
        count: count ? { id: count.id, number: count.number, label: count.label, countedOn: isoDay(count.countedOn)! } : null,
        inScope: inScopeOf(test),
        figures: cutoffFiguresOf(inScopeOf(test), facts, periodEnd),
        warnings: test.warnings as CutoffWarning[],
        linesWithoutNumber: test.linesWithoutNumber,
        linesWithoutNumberValue: textOf(test.linesWithoutNumberValue),
        lastDayInFile: isoDay(test.lastDayInFile),
        documentsReadable: readable,
        notBooked: lastChecks(checks.filter(({ bookedOn }) => bookedOn === null).map((stored) => ({ ...checkFacts(stored), stored }))).map(({ stored }) => toCheckView(stored, periodEnd, named)),
        lastDocuments: await lastDocumentsOf(db, ctx, test, readable),
        missingNumbers: missing,
        closed,
        setAside: test.setAsideAt ? { at: test.setAsideAt.toISOString(), by: named(test.setAsideByUserId!), code: test.setAsideCode!, note: test.setAsideNote } : null,
        madeBy: named(test.createdByUserId),
        madeAt: test.createdAt.toISOString(),
        conclusions: signOffs.flatMap((one, i) => (one.step === 'CONCLUDED' ? [toConclusion(one, signOffs.slice(i + 1), named)] : [])).reverse(),
        conclusionOutOfDate: outOfDate,
        standsOn,
        lastSignOff: signOffs.at(-1)?.ordinal ?? 0,
        can: {
            record: open && readable && mayRecordInventory(ctx),
            review: open && mayReviewInventory(ctx) && conclusion !== null && !outOfDate && review === null && conclusion.concludedByUserId !== ctx.userId,
            setAside: open && mayRecordInventory(ctx),
        },
    };
}

async function readTest(db: PrismaTx, ctx: RequestContext, testId: string): Promise<StoredCutoffTest> {
    const test = await AuditInventoryCutoffRepository.get(db, ctx, testId);
    if (!test) throw notFound('Cut-off test not found');
    return test;
}

/** The test, with its audit held against being completed and the test against being set aside until the end. */
async function holdTest(db: PrismaTx, ctx: RequestContext, testId: string, how: 'SHARED' | 'ALONE' = 'SHARED') {
    const found = await AuditInventoryCutoffRepository.get(db, ctx, testId);
    const audit = found && (await (how === 'ALONE' ? AuditRepository.lockStatus(db, ctx, found.auditId) : AuditRepository.lockStatusShared(db, ctx, found.auditId)));
    const test = audit && (await AuditInventoryCutoffRepository.get(db, ctx, testId));
    if (!test) throw notFound('Cut-off test not found');
    return {
        test,
        assertOpen: () => {
            if (test.setAsideAt !== null) throw new ConflictError('This cut-off test was set aside.', { reason: 'CUTOFF_SET_ASIDE' });
            if (isAuditReadOnly(audit!.status)) throw new ConflictError('This audit is completed or cancelled, so nothing can be recorded in it.', { reason: 'AUDIT_CLOSED' });
        },
    };
}

// ─── The tests of an audit ───

async function summariesOf(db: PrismaTx, ctx: RequestContext, tests: readonly StoredCutoffTest[]): Promise<CutoffTestSummary[]> {
    const names = await AuditInventoryReadRepository.namesOf(db, ctx, [...new Set(tests.map(({ datasetId }) => datasetId))]);
    const marks = Map.groupBy(await AuditInventoryJudgementRepository.signOffMarksOfCutoffs(db, ctx, tests.map(({ id }) => id)), ({ cutoffTestId }) => cutoffTestId);
    const summaries: CutoffTestSummary[] = [];
    for (const test of tests) {
        const checks = await readChecks(db, ctx, test.id);
        const figures = cutoffFiguresOf(inScopeOf(test), checks.map(checkFacts), isoDay(test.periodEndOn)!);
        const { conclusion, outOfDate, review } = signOffStanding(marks.get(test.id) ?? [], standsOnOf(test, checks));
        summaries.push({
            id: test.id,
            number: test.number,
            datasetLabel: names.get(test.datasetId)?.label ?? '',
            periodEndOn: isoDay(test.periodEndOn)!,
            fromOn: isoDay(test.fromOn)!,
            toOn: isoDay(test.toOn)!,
            documents: figures.inScope.documents,
            checked: figures.checked.documents,
            errors: figures.errors,
            net: figures.net,
            currency: test.currency,
            setAside: test.setAsideAt !== null,
            conclusion: conclusion && { outOfDate, reviewed: review && { at: review.signedAt.toISOString() } },
            madeAt: test.createdAt.toISOString(),
        });
    }
    return summaries;
}

/** Why a file of movements cannot be tested, or null. */
function whyNotMovements(dataset: DatasetForInventory): NotEnough | null {
    const unread = whyNoRows(dataset);
    if (unread !== null) return unread;
    return factsOf(dataset)!.filledColumns.includes('docNo') ? null : 'DOCUMENT_NUMBER_MISSING';
}

/** The cut-off tests of an audit, and what another can be made with. */
export async function listCutoffTests(ctx: RequestContext, auditId: string): Promise<CutoffTestsView> {
    assertCanReadInventory(ctx);
    await assertInEdition(ctx);
    return runInTenantContext(ctx, async (db) => {
        const audit = await readAudit(db, ctx, auditId);
        const closed = isAuditReadOnly(audit.status);
        const tests = await AuditInventoryCutoffRepository.listForAudit(db, ctx, audit.id);
        const datasets = (await AuditInventoryReadRepository.listForAudit(db, ctx, audit.id)).filter((dataset) => factsOf(dataset) !== null && (dataset.status === 'COMPLETE' || isRunningDataset(dataset.status)));
        const counts = await AuditInventoryCountRepository.listForAudit(db, ctx, audit.id);
        return {
            audit,
            closed,
            tests: await summariesOf(db, ctx, tests),
            choices: {
                movements: datasets
                    .filter(({ datasetKind }) => datasetKind === 'STOCK_MOVEMENTS')
                    .map((dataset) => ({ datasetId: dataset.id, label: dataset.label, rows: dataset.rowsTotal, periodStart: isoDay(dataset.periodStart), periodEnd: isoDay(dataset.periodEnd)!, why: whyNotMovements(dataset) })),
                listDays: [...new Set(datasets.filter(({ datasetKind }) => datasetKind === 'STOCK_LIST').map(({ periodEnd }) => isoDay(periodEnd)!))].sort().reverse(),
                counts: counts.map((count) => ({ countId: count.id, number: count.number, label: count.label, countedOn: isoDay(count.countedOn)!, setAside: count.setAsideAt !== null })),
            },
            can: { make: !closed && mayRecordInventory(ctx) },
        };
    });
}

export async function getCutoffTest(ctx: RequestContext, testId: string): Promise<CutoffTestView> {
    assertCanReadInventory(ctx);
    await assertInEdition(ctx);
    return runInTenantContext(ctx, async (db) => toTestView(db, ctx, await readTest(db, ctx, testId)));
}

// ─── Its documents ───

const CURSOR = /^(\d{1,4})\|(\d{4}-\d{2}-\d{2})\|(IN|OUT)\|([\s\S]{1,100})$/;

/** A page of the window's documents, nearest to the period end first, each with its last check. */
export async function listCutoffDocuments(ctx: RequestContext, testId: string, query: CutoffDocumentsQuery): Promise<CutoffDocumentsPageView> {
    assertCanReadInventory(ctx);
    await assertInEdition(ctx);
    let after = null;
    if (query.after !== undefined) {
        const parts = CURSOR.exec(query.after);
        if (!parts) throw badRequest('This page cannot be read from there.', { reason: 'CURSOR_INVALID' });
        after = { distance: Number(parts[1]), bookedOn: parts[2]!, flow: parts[3] as CutoffFlow, docNo: parts[4]! };
    }
    return runInTenantContext(ctx, async (db) => {
        const test = await readTest(db, ctx, testId);
        const unreadable = whyUnreadable(await AuditInventoryReadRepository.get(db, ctx, test.datasetId));
        if (unreadable !== null) return { documents: [], nextAfter: null, unreadable };
        const periodEnd = isoDay(test.periodEndOn)!;
        const page = await AuditInventoryReadRepository.cutoffDocuments(db, ctx, { datasetId: test.datasetId, from: isoDay(test.fromOn)!, to: isoDay(test.toOn)!, periodEnd, after, take: CUTOFF_PAGE });
        const checks = await AuditInventoryCutoffRepository.checksOfNumbers(db, ctx, test.id, [...new Set(page.rows.map(({ docNo }) => docNo))]);
        const ofDocument = Map.groupBy(checks, (check) => `${check.flow}\u0000${isoDay(check.bookedOn) ?? ''}\u0000${check.docNo}`);
        const named = await peopleNamed(db, checks.map(({ recordedByUserId }) => recordedByUserId));
        const documents = page.rows.map(({ distance: _distance, ...row }): CutoffDocumentView => {
            const its = ofDocument.get(`${row.flow}\u0000${row.bookedOn}\u0000${row.docNo}`) ?? [];
            const last = its.at(-1);
            return { ...row, side: sideOf(row.bookedOn, periodEnd), check: last ? toCheckView(last, periodEnd, named) : null, checks: its.length };
        });
        const tail = page.rows.at(-1);
        return { documents, nextAfter: page.more && tail ? `${tail.distance}|${tail.bookedOn}|${tail.flow}|${tail.docNo}` : null, unreadable: null };
    });
}

/** The documents of one number and way anywhere in the file: what "Add a document" finds. */
export async function findCutoffDocument(ctx: RequestContext, testId: string, query: CutoffNumberQuery): Promise<{ documents: CutoffDocumentView[]; more: boolean }> {
    assertCanReadInventory(ctx);
    await assertInEdition(ctx);
    return runInTenantContext(ctx, async (db) => {
        const test = await readTest(db, ctx, testId);
        if (whyUnreadable(await AuditInventoryReadRepository.get(db, ctx, test.datasetId)) !== null) {
            throw new ConflictError('The rows of this file were removed, so nothing can be looked for in it.', { reason: 'DATASET_LINES_REMOVED' });
        }
        const periodEnd = isoDay(test.periodEndOn)!;
        const found = await AuditInventoryReadRepository.cutoffDocumentsOfNumber(db, ctx, { datasetId: test.datasetId, docNo: query.docNo, flow: query.flow });
        const checks = await AuditInventoryCutoffRepository.checksOfNumbers(db, ctx, test.id, [query.docNo]);
        const named = await peopleNamed(db, checks.map(({ recordedByUserId }) => recordedByUserId));
        const documents = found.rows.map((row): CutoffDocumentView => {
            const its = checks.filter((check) => check.flow === row.flow && isoDay(check.bookedOn) === row.bookedOn);
            const last = its.at(-1);
            return { ...row, side: sideOf(row.bookedOn, periodEnd), check: last ? toCheckView(last, periodEnd, named) : null, checks: its.length };
        });
        return { documents, more: found.more };
    });
}

// ─── Making one ───

async function madeBefore(db: PrismaTx, ctx: RequestContext, input: MakeCutoffTestInput): Promise<StoredCutoffTest | null> {
    const known = await AuditInventoryCutoffRepository.findByCommand(db, ctx, input.commandKey);
    if (known === null) return null;
    const window = windowOf(input.periodEndOn, input.daysBefore, input.daysAfter);
    const isSame =
        known.createdByUserId === ctx.userId && known.auditId === input.auditId && known.datasetId === input.datasetId && known.countId === input.countId && isoDay(known.periodEndOn) === input.periodEndOn && isoDay(known.fromOn) === window.from && isoDay(known.toOn) === window.to;
    if (!isSame) throw keyReused();
    return known;
}

/** The file of movements, asked for before the test is made and again after it. */
async function datasetToTest(db: PrismaTx, ctx: RequestContext, input: MakeCutoffTestInput, window: { from: string; to: string }): Promise<DatasetForInventory> {
    const dataset = await AuditInventoryReadRepository.get(db, ctx, input.datasetId);
    if (!dataset || !factsOf(dataset) || dataset.auditId !== input.auditId || dataset.status === 'DELETED') throw notFound('Client data not found');
    if (dataset.datasetKind !== 'STOCK_MOVEMENTS') throw badRequest('This client data is not stock movements.', { reason: 'WRONG_KIND_OF_DATA' });
    const why = whyNotMovements(dataset);
    if (why === 'DATASET_NOT_COMPLETE') throw new ConflictError('These movements were not imported completely, so nothing can be tested with them.', { reason: why });
    if (why === 'DATASET_LINES_REMOVED') throw new ConflictError('The rows of these movements were removed. Import the client’s file again to test with it.', { reason: why });
    if (why === 'DOCUMENT_NUMBER_MISSING') throw new ConflictError('These movements have no document numbers, so they cannot be grouped into documents.', { reason: why });
    const start = isoDay(dataset.periodStart) ?? isoDay(dataset.periodEnd)!;
    if (isoDay(dataset.periodEnd)! < window.from || start > window.to) throw new ConflictError('These movements have no day in the window chosen.', { reason: 'PERIOD_NOT_COVERED', from: window.from, to: window.to });
    return dataset;
}

/**
 * Make a cut-off test of a file of movements: freeze the window and what is in it. The
 * same request sent again answers with the first test.
 */
export async function makeCutoffTest(ctx: RequestContext, input: MakeCutoffTestInput): Promise<CutoffTestView> {
    assertCanRecordInventory(ctx);
    await assertInEdition(ctx);
    return runInTenantContext(ctx, async (db) => {
        const audit = await readAudit(db, ctx, input.auditId);
        await AuditInventoryCountRepository.waitTurn(db, ctx, `command:${input.commandKey}`);
        const before = await madeBefore(db, ctx, input);
        if (before) return toTestView(db, ctx, before);
        if (isAuditReadOnly(audit.status)) throw new ConflictError('This audit is completed or cancelled, so nothing can be recorded in it.', { reason: 'AUDIT_CLOSED' });

        let countDay: string | null = null;
        if (input.countId !== null) {
            const count = await AuditInventoryCountRepository.get(db, ctx, input.countId);
            if (!count || count.auditId !== input.auditId) throw notFound('Count not found');
            if (count.setAsideAt !== null) throw new ConflictError('This count was set aside.', { reason: 'COUNT_SET_ASIDE' });
            countDay = isoDay(count.countedOn);
        }
        if (windowRefusal(input.periodEndOn, input.daysBefore, input.daysAfter, countDay) !== null) {
            throw badRequest('A window is 1 to 31 days each side of the period end, or as far as the day of the count, up to 62.', { reason: 'DAYS_INVALID' });
        }
        const window = windowOf(input.periodEndOn, input.daysBefore, input.daysAfter);
        const dataset = await datasetToTest(db, ctx, input, window);

        const read = { datasetId: dataset.id, from: window.from, to: window.to };
        const [scope, edges] = await Promise.all([AuditInventoryReadRepository.cutoffScope(db, ctx, { ...read, periodEnd: input.periodEndOn }), AuditInventoryReadRepository.cutoffEdges(db, ctx, read)]);
        const inScope = Object.fromEntries(CUTOFF_FLOWS.map((flow) => [flow, Object.fromEntries(CUTOFF_SIDES.map((side) => [side, { documents: 0, value: '0', withoutValue: 0 }]))])) as unknown as InScope;
        for (const row of scope) inScope[row.flow][row.side] = { documents: row.documents, value: row.value, withoutValue: row.withoutValue };
        const warnings: CutoffWarning[] = [];
        if (edges.lastDayInFile === null || edges.lastDayInFile <= input.periodEndOn) warnings.push('NOTHING_AFTER_PERIOD_END');
        else if (edges.lastDayInFile < window.to) warnings.push('DATA_ENDS_EARLIER');
        if (edges.linesWithoutNumber > 0) warnings.push('LINES_WITHOUT_NUMBER');

        // One number at a time in an audit.
        await AuditInventoryCountRepository.waitTurn(db, ctx, `cutoff:${audit.id}`);
        const meanwhile = await madeBefore(db, ctx, input);
        if (meanwhile) return toTestView(db, ctx, meanwhile);
        const kept = await AuditInventoryCutoffRepository.listForAudit(db, ctx, audit.id);
        if (kept.filter(({ setAsideAt }) => setAsideAt === null).length >= CUTOFF_TESTS_PER_AUDIT) {
            throw new ConflictError(`An audit holds up to ${CUTOFF_TESTS_PER_AUDIT} cut-off tests. Set one aside first.`, { reason: 'CUTOFF_TESTS_MAX', max: CUTOFF_TESTS_PER_AUDIT, of: 'LIVE' });
        }
        if (kept.length >= CUTOFF_TESTS_READ) throw new ConflictError(`An audit keeps up to ${CUTOFF_TESTS_READ} cut-off tests, those set aside included.`, { reason: 'CUTOFF_TESTS_MAX', max: CUTOFF_TESTS_READ, of: 'KEPT' });
        const number = (kept[0]?.number ?? 0) + 1;
        const test = await AuditInventoryCutoffRepository.add(db, ctx, {
            auditId: audit.id,
            number,
            formulaVersion: CUTOFF_FORMULA_VERSION,
            datasetId: dataset.id,
            datasetHash: dataset.contentHash!,
            currency: dataset.currency,
            periodEndOn: input.periodEndOn,
            fromOn: window.from,
            toOn: window.to,
            countId: input.countId,
            inScope,
            linesWithoutNumber: edges.linesWithoutNumber,
            linesWithoutNumberValue: edges.linesWithoutNumberValue,
            lastDayInFile: edges.lastDayInFile,
            warnings,
            commandKey: input.commandKey,
        });

        const held = await AuditRepository.lockStatus(db, ctx, audit.id);
        if (!held) throw notFound('Audit not found');
        if (isAuditReadOnly(held.status)) throw new ConflictError('This audit was completed or cancelled meanwhile, so nothing can be recorded in it.', { reason: 'AUDIT_CLOSED' });
        await datasetToTest(db, ctx, input, window);
        const view = await toTestView(db, ctx, test);
        await logEvent(db, ctx, {
            action: 'INVENTORY_CUTOFF_TEST_MADE',
            entityType: 'AuditInventoryCutoffTest',
            entityId: test.id,
            detailsJson: { category: 'custom', event: 'inventory_cutoff_test_made', auditId: audit.id, number, datasetId: dataset.id, contentHash: dataset.contentHash, periodEndOn: input.periodEndOn, fromOn: window.from, toOn: window.to, documents: view.figures.inScope.documents, warnings },
        });
        return view;
    });
}

export async function setCutoffTestAside(ctx: RequestContext, testId: string, input: SetInventoryRunAsideInput): Promise<CutoffTestView> {
    assertCanRecordInventory(ctx);
    await assertInEdition(ctx);
    const note = cleanOrNull(input.setAside.note, REASON_MAX);
    if (input.setAside.code === 'OTHER_REASON' && note === null) throw badRequest('Say why it is set aside.', { reason: 'NOTE_NEEDED' });
    return runInTenantContext(ctx, async (db) => {
        const { test, assertOpen } = await holdTest(db, ctx, testId, 'ALONE');
        assertOpen();
        if (!(await AuditInventoryCutoffRepository.setAside(db, ctx, test.id, { code: input.setAside.code, note }))) throw new ConflictError('This cut-off test was set aside.', { reason: 'CUTOFF_SET_ASIDE' });
        await logEvent(db, ctx, {
            action: 'INVENTORY_CUTOFF_TEST_SET_ASIDE',
            entityType: 'AuditInventoryCutoffTest',
            entityId: test.id,
            detailsJson: { category: 'custom', event: 'inventory_cutoff_test_set_aside', auditId: test.auditId, number: test.number, code: input.setAside.code },
        });
        return toTestView(db, ctx, await readTest(db, ctx, test.id));
    });
}

// ─── What the auditor read of a document ───

export interface RecordedCutoffCheckView {
    check: CutoffCheckView;
    test: CutoffTestView;
}

function readAmount(typed: string | null): string | null {
    if (typed === null) return null;
    const read = readQuantity(typed);
    if (!read.ok) throw badRequest('This is not an amount. Use digits, one decimal mark, * and +.', { reason: 'AMOUNT_INVALID', field: 'wrongValue', why: read.reason });
    if (read.value === '0' || read.value.startsWith('-')) throw badRequest('An amount here is above zero.', { reason: 'AMOUNT_INVALID', field: 'wrongValue' });
    return read.value;
}

/**
 * Record the day the goods of one document really moved, or that its paper was not
 * produced. A document booked in the file is read from it here; one in no line of it is
 * added from the paper, with the amount the auditor typed.
 */
export async function recordCutoffCheck(ctx: RequestContext, testId: string, input: RecordCutoffCheckInput): Promise<RecordedCutoffCheckView> {
    assertCanRecordInventory(ctx);
    await assertInEdition(ctx);
    const note = cleanOrNull(input.note, CUTOFF_NOTE_MAX);
    const wrongValue = readAmount(input.wrongValue);
    if (input.bookedOn === null && input.severalDocuments) throw badRequest('A document nobody booked is one document.', { reason: 'SEVERAL_NEEDS_BOOKED' });
    if (input.bookedOn !== null && !input.severalDocuments && wrongValue !== null) throw badRequest('Type the part that is wrong only when these are several documents.', { reason: 'WRONG_VALUE_NEEDS_SEVERAL' });
    return runInTenantContext(ctx, async (db) => {
        const { test, assertOpen } = await holdTest(db, ctx, testId);
        const periodEnd = isoDay(test.periodEndOn)!;
        await AuditInventoryCountRepository.waitTurn(db, ctx, `command:${input.commandKey}`);
        await AuditInventoryCountRepository.waitTurn(db, ctx, `cutoff:${test.id}:${input.flow}:${input.bookedOn ?? ''}:${input.docNo}`);
        const before = await AuditInventoryCutoffRepository.checkByCommand(db, ctx, input.commandKey);
        if (before) {
            const isSame =
                before.testId === test.id && before.recordedByUserId === ctx.userId && before.docNo === input.docNo && before.flow === input.flow && isoDay(before.bookedOn) === input.bookedOn && isoDay(before.movedOn) === input.movedOn && before.notProduced === input.notProduced && before.severalDocuments === input.severalDocuments && textOf(before.wrongValue) === wrongValue && before.cutoffNote === note;
            if (!isSame) throw keyReused();
            return { check: toCheckView(before, periodEnd, await peopleNamed(db, [before.recordedByUserId])), test: await toTestView(db, ctx, test) };
        }
        assertOpen();
        if (whyUnreadable(await AuditInventoryReadRepository.get(db, ctx, test.datasetId)) !== null) {
            throw new ConflictError('The rows of this file were removed, so nothing more can be checked against it.', { reason: 'DATASET_LINES_REMOVED' });
        }
        const inFile = await AuditInventoryReadRepository.cutoffDocumentsOfNumber(db, ctx, { datasetId: test.datasetId, docNo: input.docNo, flow: input.flow });
        let lineCount: number | null = null;
        let bookedValue: string | null = null;
        if (input.bookedOn === null) {
            if (inFile.rows.length > 0) throw new ConflictError('This number is in the file. Check it where it was booked.', { reason: 'DOCUMENT_IN_FILE', bookedOn: inFile.rows.map(({ bookedOn }) => bookedOn) });
        } else {
            const booked = inFile.rows.find(({ bookedOn }) => bookedOn === input.bookedOn);
            if (!booked) throw notFound('Document not found');
            lineCount = booked.lines;
            bookedValue = booked.value;
            if (wrongValue !== null && bookedValue !== null) {
                const whole = toMillionths(bookedValue);
                if (toMillionths(wrongValue) > (whole < ZERO ? -whole : whole)) throw badRequest('The part that is wrong is more than the whole document.', { reason: 'WRONG_VALUE_TOO_LARGE' });
            }
        }
        const earlier = await AuditInventoryCutoffRepository.checksOf(db, ctx, test.id, { docNo: input.docNo, flow: input.flow, bookedOn: input.bookedOn });
        const last = earlier.at(-1)?.ordinal ?? 0;
        if (last !== input.after) throw new ConflictError('Somebody checked this document since you opened the page. Reload it and read their check.', { reason: 'CHECK_CHANGED' });
        if (last >= CUTOFF_CHECKS_PER_DOCUMENT) throw new ConflictError(`A document holds up to ${CUTOFF_CHECKS_PER_DOCUMENT} checks.`, { reason: 'CHECKS_MAX', max: CUTOFF_CHECKS_PER_DOCUMENT });
        await readChecks(db, ctx, test.id);
        const stored = await AuditInventoryCutoffRepository.addCheck(db, ctx, {
            testId: test.id,
            ordinal: last + 1,
            docNo: input.docNo,
            flow: input.flow,
            bookedOn: input.bookedOn,
            lineCount,
            bookedValue,
            wrongValue,
            severalDocuments: input.severalDocuments,
            movedOn: input.movedOn,
            notProduced: input.notProduced,
            cutoffNote: note,
            commandKey: input.commandKey,
        });
        const judged = toCheckView(stored, periodEnd, await peopleNamed(db, [stored.recordedByUserId]));
        // The document's number is the client's data, so the trail names only where it stands.
        await logEvent(db, ctx, {
            action: 'INVENTORY_CUTOFF_CHECKED',
            entityType: 'AuditInventoryCutoffCheck',
            entityId: stored.id,
            detailsJson: { category: 'custom', event: 'inventory_cutoff_checked', auditId: test.auditId, testId: test.id, number: stored.ordinal, flow: input.flow, booked: input.bookedOn !== null, outcome: judged.outcome },
        });
        return { check: judged, test: await toTestView(db, ctx, test) };
    });
}

// ─── A conclusion and its review ───

const nextSignOff = (signOffs: readonly StoredSignOff[]): number => {
    if (signOffs.length >= SIGN_OFFS_PER_COUNT) throw new ConflictError(`A cut-off test holds up to ${SIGN_OFFS_PER_COUNT} conclusions and reviews.`, { reason: 'SIGN_OFFS_MAX', max: SIGN_OFFS_PER_COUNT });
    return (signOffs.at(-1)?.ordinal ?? 0) + 1;
};

/** What a conclusion was given on, as it read then. Amounts as text. */
const figuresThen = (view: CutoffTestView): CutoffFiguresThen => ({ currency: view.currency, periodEndOn: view.periodEndOn, fromOn: view.fromOn, toOn: view.toOn, ...view.figures, warnings: view.warnings });

/** Conclude about a test in words, on what it said when it was read. The last conclusion counts. */
export async function concludeCutoffTest(ctx: RequestContext, testId: string, input: ConcludeInventoryCountInput): Promise<CutoffTestView> {
    assertCanRecordInventory(ctx);
    await assertInEdition(ctx);
    const conclusion = cleanOrNull(input.conclusion, CONCLUSION_MAX);
    if (conclusion === null) throw badRequest('Write what you conclude.', { reason: 'CONCLUSION_NEEDED' });
    return runInTenantContext(ctx, async (db) => {
        const { test, assertOpen } = await holdTest(db, ctx, testId, 'ALONE');
        await AuditInventoryCountRepository.waitTurn(db, ctx, `command:${input.commandKey}`);
        const before = await AuditInventoryJudgementRepository.signOffByCommand(db, ctx, input.commandKey);
        if (before) {
            if (before.cutoffTestId !== test.id || before.step !== 'CONCLUDED' || before.concludedByUserId !== ctx.userId || before.inventoryConclusion !== conclusion) throw keyReused();
            return toTestView(db, ctx, test);
        }
        assertOpen();
        const read = await toTestView(db, ctx, test);
        if (read.standsOn !== input.standsOn) throw new ConflictError('Something was recorded in this test since you opened the page. Reload it and read it again.', { reason: 'RESULTS_CHANGED' });
        if (read.lastSignOff !== input.after) throw new ConflictError('Somebody concluded or reviewed since you opened the page. Reload it and read that first.', { reason: 'CONCLUSION_CHANGED' });
        const ordinal = nextSignOff(await AuditInventoryJudgementRepository.signOffsOfCutoff(db, ctx, test.id));
        const stored = await AuditInventoryJudgementRepository.addSignOff(db, ctx, {
            auditId: test.auditId,
            source: 'CUTOFF',
            cutoffTestId: test.id,
            ordinal,
            step: 'CONCLUDED',
            inventoryConclusion: conclusion,
            concludedByUserId: ctx.userId,
            standsOn: read.standsOn,
            rulesVersion: test.formulaVersion,
            figures: figuresThen(read) as unknown as Prisma.InputJsonValue,
            commandKey: input.commandKey,
        });
        await logEvent(db, ctx, {
            action: 'INVENTORY_CONCLUDED',
            entityType: 'AuditInventorySignOff',
            entityId: stored.id,
            detailsJson: { category: 'custom', event: 'inventory_concluded', auditId: test.auditId, cutoffTestId: test.id, number: ordinal, standsOn: read.standsOn },
        });
        return toTestView(db, ctx, test);
    });
}

/** Review the last conclusion, as another person who manages audits. It is refused for one given before the last change. */
export async function reviewCutoffTest(ctx: RequestContext, testId: string, input: ReviewInventoryCountInput): Promise<CutoffTestView> {
    assertCanReviewInventory(ctx);
    await assertInEdition(ctx);
    return runInTenantContext(ctx, async (db) => {
        const { test, assertOpen } = await holdTest(db, ctx, testId, 'ALONE');
        await AuditInventoryCountRepository.waitTurn(db, ctx, `command:${input.commandKey}`);
        const signOffs = await AuditInventoryJudgementRepository.signOffsOfCutoff(db, ctx, test.id);
        const before = await AuditInventoryJudgementRepository.signOffByCommand(db, ctx, input.commandKey);
        if (before) {
            const reviewed = signOffs.find(({ ordinal }) => ordinal === before.ordinal - 1);
            if (before.cutoffTestId !== test.id || before.step !== 'REVIEWED' || before.reviewedByUserId !== ctx.userId || reviewed?.ordinal !== input.conclusion) throw keyReused();
            return toTestView(db, ctx, test);
        }
        assertOpen();
        const now = standsOnOf(test, await readChecks(db, ctx, test.id));
        const { conclusion, outOfDate, review } = signOffStanding(signOffs, now);
        if (conclusion === null) throw new ConflictError('There is no conclusion to review yet.', { reason: 'NOT_CONCLUDED' });
        if (conclusion.ordinal !== input.conclusion) throw new ConflictError('There is a newer conclusion. Reload the page and read it.', { reason: 'CONCLUSION_CHANGED' });
        if (conclusion.concludedByUserId === ctx.userId) throw forbidden('Another person has to review your conclusion.', { reason: 'OWN_CONCLUSION' });
        if (outOfDate) throw new ConflictError('This conclusion was given before the last change. It has to be given again first.', { reason: 'CONCLUSION_OUT_OF_DATE' });
        if (review !== null) throw new ConflictError('This conclusion was already reviewed.', { reason: 'ALREADY_REVIEWED' });
        const ordinal = nextSignOff(signOffs);
        const stored = await AuditInventoryJudgementRepository.addSignOff(db, ctx, {
            auditId: test.auditId,
            source: 'CUTOFF',
            cutoffTestId: test.id,
            ordinal,
            step: 'REVIEWED',
            concludedByUserId: conclusion.concludedByUserId,
            reviewedByUserId: ctx.userId,
            standsOn: now,
            rulesVersion: conclusion.rulesVersion,
            commandKey: input.commandKey,
        });
        await logEvent(db, ctx, {
            action: 'INVENTORY_REVIEWED',
            entityType: 'AuditInventorySignOff',
            entityId: stored.id,
            detailsJson: { category: 'custom', event: 'inventory_reviewed', auditId: test.auditId, cutoffTestId: test.id, number: ordinal, conclusion: conclusion.ordinal, standsOn: now },
        });
        return toTestView(db, ctx, test);
    });
}

