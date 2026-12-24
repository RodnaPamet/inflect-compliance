/**
 * How a SAF-T file is written over many short steps (Inflect Business P19).
 *
 * A file is read twice. The first reading finds everything that is missing
 * and compares every section with the frozen books; only when nothing is
 * blocked does the second one write. So a figure that does not tie, or a code
 * nobody chose, never reaches a file, and each section can state its totals
 * before its records, as the format asks.
 *
 * A step runs whole pages until it has read or written enough. "Enough" is
 * counted in records and bytes and never in time, so the same books are cut
 * into the same pieces wherever and whenever they are written.
 */
import type { PrismaTx } from '@/lib/db-context';
import { SAFT_RULES, saftSchemaOn } from '@/lib/erp/saft/rules';
import { validateSaft, type SaftExpected } from '@/lib/erp/saft/validator';
import { saftFileName } from '@/lib/erp/saft/file-names';
import { SaftXmlWriter } from '@/lib/erp/saft/xml-writer';
import { sha256Hex } from '@/lib/erp/vat/hash';
import { notFound } from '@/lib/errors/types';
import type { FilingBook, FilingPacketRef, FilingPart, FilingStep } from '../filing/packet-service';
import { sofiaDay } from '../tax-support';
import { loadSaftCompanyInTx, type SaftCompany, type SaftSpan } from './company';
import { SaftFindings, type SaftFindingState } from './findings';
import { saftContributorsInTx } from './source';
import type { SaftTie } from './tie-outs';

export const SAFT_CONTENT_CONTRACT = 'inflect-erp-saft-file/1';
/** Records one step reads or writes before it stops at the next page's end. */
const STEP_WORK = 500;
const PART_BYTES = 512 * 1024;
const PARTS_MAX = 1_000;

type Cursor = string | number | null;

/** What one page of a stage gets. `w` is written to only by the stages that write. */
export interface StageRun<T> {
    readonly db: PrismaTx;
    readonly c: SaftCompany;
    readonly w: SaftXmlWriter;
    readonly cursor: Cursor;
    readonly tally: T;
    readonly createdOn: string;
}

export interface SaftStage<T> {
    readonly name: string;
    /** One page. `next` is where the following page starts, or null at the stage's end. */
    run(x: StageRun<T>): Promise<{ readonly next: Cursor; readonly work: number }>;
}

/** One kind of file. */
export interface SaftFlow<T> {
    readonly kind: SaftExpected['datasetKind'];
    empty(): T;
    readonly scan: readonly SaftStage<T>[];
    readonly write: readonly SaftStage<T>[];
    /** The comparisons made while scanning, kept with the packet whether they agreed or not. */
    ties(tally: T): readonly SaftTie[];
    /** What the finished file must hold, counted by the validator on its own reading. */
    expected(tally: T): Readonly<Record<string, number>>;
}

interface BuildState<T> {
    v: 1;
    stage: number;
    cursor: Cursor;
    partNo: number;
    bytes: number;
    open: string[];
    createdOn: string;
    findings: SaftFindingState;
    tally: T;
}

/** Something a stage found that makes going on pointless. */
export const TOO_LARGE = 'ERP_SAFT_TOO_LARGE';

/**
 * The day the file says it was made. It is the day its packet was started and
 * not the clock's, or one packet written over midnight, or read again, would
 * not be one file.
 */
async function firstState<T>(db: PrismaTx, tenantId: string, packetId: string, flow: SaftFlow<T>): Promise<BuildState<T>> {
    const packet = await db.erpFilingPacket.findFirst({ where: { id: packetId, tenantId }, select: { createdAt: true } });
    if (!packet) throw notFound('Filing packet not found.');
    return { v: 1, stage: 0, cursor: null, partNo: 1, bytes: 0, open: [], createdOn: sofiaDay(packet.createdAt), findings: {}, tally: flow.empty() };
}

function partsOf(text: readonly string[], state: { partNo: number; bytes: number }, records: number): FilingPart[] {
    const all = Buffer.from(text.join(''), 'utf8');
    const parts: FilingPart[] = [];
    for (let at = 0; at < all.length; at += PART_BYTES) {
        parts.push({ partKind: 'SAFT_XML', partNo: state.partNo, bytes: all.subarray(at, at + PART_BYTES), recordCount: at === 0 ? records : 0 });
        state.partNo += 1;
    }
    state.bytes += all.length;
    return parts;
}

export async function runSaftStep<T>(
    db: PrismaTx, tenantId: string, book: FilingBook, packet: Pick<FilingPacketRef, 'id' | 'periodLabel'>, span: SaftSpan, flow: SaftFlow<T>, stored: unknown,
): Promise<FilingStep> {
    const state = (stored as BuildState<T> | null) ?? (await firstState(db, tenantId, packet.id, flow));
    const findings = new SaftFindings(state.findings);
    if (saftSchemaOn(state.createdOn)?.auditFileVersion !== SAFT_RULES.writes) findings.block('SCHEMA_NOT_IN_FORCE', null, { day: state.createdOn });
    const finished = async (parts: FilingPart[], file: Record<string, unknown> | null): Promise<FilingStep> => ({
        done: true, parts, findings: findings.list(), contributorUserIds: await saftContributorsInTx(db, tenantId, book.id),
        content: {
            contract: SAFT_CONTENT_CONTRACT, datasetKind: flow.kind, periodLabel: packet.periodLabel, auditFileVersion: SAFT_RULES.writes, createdOn: state.createdOn,
            fileWritten: file !== null, ties: flow.ties(state.tally), ...(file ?? {}),
        },
    });

    const stages = [...flow.scan, ...flow.write];
    // Checking the whole file is a step of its own, however little there was to write.
    if (state.stage === stages.length) return finished([], await checkFile(db, tenantId, book, packet, flow, state, findings));

    const c = await loadSaftCompanyInTx(db, tenantId, book, span, findings);
    const w = new SaftXmlWriter(state.open);
    const text: string[] = [];
    let [work, written] = [0, 0];
    while (state.stage < stages.length && work < STEP_WORK && written < PART_BYTES) {
        if (findings.blocked() && (state.stage >= flow.scan.length || findings.has(TOO_LARGE))) return finished([], null);
        // guardrail-allow: n+1 — whole pages, until this step has done its share
        const page = await stages[state.stage].run({ db, c, w, cursor: state.cursor, tally: state.tally, createdOn: state.createdOn });
        const piece = w.take();
        if (piece !== '') text.push(piece);
        written += Buffer.byteLength(piece, 'utf8');
        work += page.work;
        state.cursor = page.next;
        if (page.next === null) state.stage += 1;
    }
    const parts = partsOf(text, state, state.stage > flow.scan.length ? work : 0);
    if (state.bytes > SAFT_RULES.maxFileBytes || state.partNo > PARTS_MAX) {
        findings.block(TOO_LARGE, null, { limitBytes: String(SAFT_RULES.maxFileBytes) });
        return finished([], null);
    }
    return { done: false, parts, state: { ...state, open: w.openElements(), findings: findings.state() } };
}

/** The pieces joined again and read by the independent validator. */
async function checkFile<T>(
    db: PrismaTx, tenantId: string, book: FilingBook, packet: Pick<FilingPacketRef, 'id' | 'periodLabel'>, flow: SaftFlow<T>, state: BuildState<T>, findings: SaftFindings,
): Promise<Record<string, unknown> | null> {
    if (findings.blocked()) return null;
    const rows = await db.erpFilingPacketPart.findMany({
        where: { tenantId, packetId: packet.id, partKind: 'SAFT_XML' }, orderBy: { partNo: 'asc' }, take: PARTS_MAX, select: { filingPartBase64: true },
    });
    const bytes = Buffer.concat(rows.map((r) => Buffer.from(r.filingPartBase64, 'base64')));
    if (bytes.length !== state.bytes) findings.block('FILE_INCOMPLETE', null, { written: String(state.bytes), kept: String(bytes.length) });
    const verdict = validateSaft(bytes, { datasetKind: flow.kind, periodLabel: packet.periodLabel, taxpayerId: book.taxpayerId, fileName: saftFileName(book.taxpayerId, packet.periodLabel) });
    // The validator quotes the file in its details, and findings are kept in the clear, so only the code and the place go on.
    for (const f of verdict.findings) {
        const at = f.line === null ? undefined : { line: String(f.line) };
        if (f.severity === 'ERROR') findings.block(f.code, f.path, at);
        else findings.warn(f.code, f.path, at);
    }
    if (verdict.status === 'UNRESOLVED') findings.block('VALIDATOR_UNRESOLVED');
    if (verdict.truncated) findings.warn('VALIDATOR_FINDINGS_CUT');
    for (const [name, count] of Object.entries(flow.expected(state.tally))) {
        if (verdict.status === 'VALID' && (verdict.counts[name] ?? 0) !== count) findings.block('FILE_COUNT_DIFFERS', name, { books: String(count), file: String(verdict.counts[name] ?? 0) });
    }
    return {
        byteLength: bytes.length, sha256: sha256Hex(bytes),
        validation: { status: verdict.status, schemaVersion: verdict.schemaVersion, schemaSha256: verdict.schemaSha256, counts: verdict.counts, totals: verdict.totals },
    };
}
