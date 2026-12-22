/**
 * Imports: the person's acts and the reads (Islestone module A39a; Islestone's
 * `usecases/import/work-import.ts`, sub-phase 5.5a, same licensor; its owner
 * decisions 724 to 740).
 *
 *   upload ─► MAPPING ─dry run─► CHECKING ─► CHECKED ─import─► IMPORTING ─► COMPLETED ─undo─► UNDOING ─► UNDONE
 *
 * Every act is that of one who administers the module (`pm_admin.manage`), a
 * person only, on the import's version (`If-Match`), and claims the row with one
 * conditional write naming the statuses it starts from
 * (`WorkImportRepository.claim`). The dry run, the import's chunks and the undo
 * are jobs (`import-run.ts`) that act as the person who last started them,
 * re-resolved each time.
 */
import { randomUUID } from 'node:crypto';

import { Prisma, type ImportEntityOutcome, type WorkImportStatus } from '@prisma/client';

import { logEvent } from '@/app-layer/events/audit';
import { enqueue } from '@/app-layer/jobs/queue';
import { assertCanDeleteImported, assertCanImport, mayImport, mayUndoImport } from '@/app-layer/policies/pm/import';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { ImportedEntityRepository, ImportPersonMatchRepository, ImportStagedRepository, WorkImportRepository, type WorkImportRow } from '@/app-layer/repositories/pm/ImportRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { TeamRepository } from '@/app-layer/repositories/pm/TeamRepository';
import { WorkItemTypeRepository } from '@/app-layer/repositories/pm/WorkItemTypeRepository';
import type { RequestContext } from '@/app-layer/types';
import { csvForLocale, toCsv } from '@/lib/csv/format-csv';
import type { PrismaTx } from '@/lib/db-context';
import { AppError, badRequest, ConflictError, internal, notFound } from '@/lib/errors/types';
import { runInPmContext, runInPmReadContext } from '@/lib/pm/db-context';
import { countOf, IMPORT_LIMITS, parseCounts } from '@/lib/pm/import/counts';
import { CsvMappingSchema, suggestColumns, type CsvMapping } from '@/lib/pm/import/csv-mapping';
import { importJobId } from '@/lib/pm/import/job-id';
import type { ImportDryRunSummary, ImportOutcomeSummary, ImportPersonDto, ImportStagedRowDto, WorkImportDto, WorkImportListItem, WorkImportViewer } from '@/lib/pm/import/types';

import { CSV_ROW_REFUSALS, type CsvStagedPayload } from './import-csv-plan';
import { CsvFileRefused, deleteCsvFile, inspectCsvFile, saveCsvUpload, type CsvFileShape } from './import-csv-source';
import { assertPm } from './policy';

// ─── Stored shapes ─────────────────────────────────────────────────────────

/** A CSV import's scope, stored encrypted (`WorkImport.scopeEncrypted`). */
export interface CsvScope {
    kind: 'csv';
    version: 1;
    fileName: string;
    sha256: string;
    shape: CsvFileShape;
    sample: string[][];
    columnValues: Record<string, string[]>;
    /** The values the dry run found, for the mapping's steps. */
    found?: { statuses: string[]; types: string[]; priorities: string[] };
}

/** `WorkImport.cursorJson`: where the chain is. */
export interface ImportCursor {
    phase: 'project' | 'items' | 'done' | 'undo';
    ordinal: number;
    projectId?: string | null;
    /**
     * The project's last live sort key when the items phase began (NULL: an
     * empty project). Every created row's key is planned from it by its
     * ordinal (`keyAt`), so a long import never appends key after key.
     */
    sortBase?: string | null;
    undo?: { deleted: number; kept: number; projectDeleted: boolean };
}

export function parseScope(row: Pick<WorkImportRow, 'scopeEncrypted'>): CsvScope {
    const parsed = JSON.parse(row.scopeEncrypted) as CsvScope;
    if (parsed.kind !== 'csv') throw internal('Not a CSV import');
    return parsed;
}

export function parseMapping(row: Pick<WorkImportRow, 'mappingEncrypted'>): CsvMapping | null {
    if (!row.mappingEncrypted) return null;
    const parsed = CsvMappingSchema.safeParse(JSON.parse(row.mappingEncrypted));
    return parsed.success ? parsed.data : null;
}

/** The source identity of the project an import made: a CSV file's one project. */
export const CSV_PROJECT_ENTITY = 'project';

export function parseCursor(row: Pick<WorkImportRow, 'cursorJson'>): ImportCursor | null {
    const c = row.cursorJson as ImportCursor | null;
    return c && typeof c === 'object' && typeof c.ordinal === 'number' ? c : null;
}

export function parseDryRun(raw: unknown): Omit<ImportDryRunSummary, 'values'> | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    return {
        counts: parseCounts(r.counts),
        refused: (r.refused as Record<string, number>) ?? {},
        notes: (r.notes as Record<string, number>) ?? {},
        keys: (r.keys as { kept: number; renumbered: number }) ?? { kept: 0, renumbered: 0 },
        rows: typeof r.rows === 'number' ? r.rows : 0,
        blocking: typeof r.blocking === 'number' ? r.blocking : 0,
    };
}

export function parseOutcome(raw: unknown): ImportOutcomeSummary | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    return {
        counts: parseCounts(r.counts),
        refused: (r.refused as Record<string, number>) ?? {},
        peopleGone: typeof r.peopleGone === 'number' ? r.peopleGone : 0,
    };
}

// ─── What the reader may do ────────────────────────────────────────────────

function viewerOf(row: WorkImportRow, ctx: RequestContext): WorkImportViewer {
    const may = mayImport(ctx);
    const s = row.status;
    const undoOpen = s === 'COMPLETED' && row.completedAt !== null && Date.now() - row.completedAt.getTime() <= IMPORT_LIMITS.undoDays * 86_400_000;
    const started = row.importStartedAt !== null;
    return {
        setMapping: may && (s === 'MAPPING' || s === 'CHECKED' || (s === 'FAILED' && !started)),
        setPeople: may && (s === 'MAPPING' || s === 'CHECKED'),
        dryRun: may && row.mappingEncrypted !== null && (s === 'MAPPING' || s === 'CHECKED' || (s === 'FAILED' && !started)),
        import: may && s === 'CHECKED',
        stop: may && s === 'IMPORTING',
        resume: may && started && (s === 'STOPPED' || s === 'FAILED'),
        cancel: may && !started && (s === 'MAPPING' || s === 'CHECKED' || s === 'FAILED'),
        undo: undoOpen && mayUndoImport(ctx),
        importAgain: may && (s === 'COMPLETED' || s === 'UNDONE'),
    };
}

/** A person's act on the import's version: the claim, or 409 with the import as it is. */
async function claimAct(
    db: PrismaTx,
    ctx: RequestContext,
    row: WorkImportRow,
    from: readonly WorkImportStatus[],
    version: number | undefined,
    data: Parameters<typeof WorkImportRepository.claim>[4],
    /** The refusal of an import at another step; its sentence is a literal, so the error dictionary holds it. */
    refuse: (at: { status: WorkImportStatus }) => ConflictError,
): Promise<void> {
    if (version !== undefined && version !== row.version) {
        throw new ConflictError('The import changed since you read it.', { reason: 'VERSION_CONFLICT', current: { version: row.version, status: row.status } });
    }
    if (!from.includes(row.status)) throw refuse({ status: row.status });
    let ok: boolean;
    try {
        ok = await WorkImportRepository.claim(db, ctx, row.id, from, data, { version: row.version, bump: true });
    } catch (err) {
        // `WorkImport_one_in_progress`: one import of a workspace checks, imports or undoes at a time.
        if (isUniqueViolation(err)) throw new ConflictError('Another import of this workspace is running. Wait for it to finish.', { reason: 'IMPORT_IN_PROGRESS' });
        throw err;
    }
    if (!ok) throw new ConflictError('The import changed since you read it.', { reason: 'VERSION_CONFLICT' });
}

function isUniqueViolation(err: unknown): boolean {
    const e = err as { code?: string; message?: string };
    return e?.code === 'P2002' || /WorkImport_one_in_progress|unique constraint/i.test(e?.message ?? '');
}

async function loadImport(db: PrismaTx, ctx: RequestContext, id: string, lock = false): Promise<WorkImportRow> {
    const row = lock ? await WorkImportRepository.lock(db, ctx, id) : await WorkImportRepository.get(db, ctx, id);
    if (!row) throw notFound('Import not found.');
    return row;
}

async function auditImport(db: PrismaTx, ctx: RequestContext, row: Pick<WorkImportRow, 'id'>, action: string, from: string | null, to: string, metadata: Record<string, unknown> = {}): Promise<void> {
    await logEvent(db, ctx, {
        action,
        entityType: 'WorkImport',
        entityId: row.id,
        details: action.replace(/_/g, ' ').toLowerCase(),
        detailsJson: { category: 'status_change', entityName: 'WorkImport', fromStatus: from, toStatus: to },
        metadata,
    });
}

// ─── The upload ────────────────────────────────────────────────────────────

/**
 * A CSV file (decision 739): written once to the staging
 * volume, its header and first rows read, a new import made in MAPPING with
 * the suggested columns. The file's SHA-256 is the source's identity so the same file imported again finds its rows. "Import again" names
 * the earlier import, whose identity and mapping the new one takes.
 */
export async function createCsvImport(
    ctx: RequestContext,
    body: AsyncIterable<Uint8Array>,
    input: { fileName: string; declaredBytes: number; previousImportId?: string | null },
): Promise<WorkImportDto> {
    await assertCanImport(ctx);
    const fileName = (input.fileName || 'import.csv').replace(/[\\/\u0000-\u001f]/g, '').slice(0, 200) || 'import.csv';
    let saved: Awaited<ReturnType<typeof saveCsvUpload>>;
    try {
        saved = await saveCsvUpload(body, input.declaredBytes);
    } catch (err) {
        if (err instanceof CsvFileRefused) throw fileRefusal(err.reason);
        throw err;
    }
    let inspected: Awaited<ReturnType<typeof inspectCsvFile>>;
    let columnValues: Record<string, string[]>;
    try {
        inspected = await inspectCsvFile(saved.fileId, saved);
        columnValues = inspected.columnValues;
    } catch (err) {
        await deleteCsvFile(saved.fileId);
        if (err instanceof CsvFileRefused) throw fileRefusal(err.reason);
        throw err;
    }
    try {
        const id = await runInPmContext(ctx, async (db) => {
            let previous: WorkImportRow | null = null;
            if (input.previousImportId) {
                previous = await loadImport(db, ctx, input.previousImportId);
                if (previous.sourceKind !== 'CSV' || (previous.status !== 'COMPLETED' && previous.status !== 'UNDONE')) {
                    throw new ConflictError('Only a completed or undone CSV import is imported again.', { reason: 'NOT_IMPORTABLE_AGAIN' });
                }
            } else {
                previous = await WorkImportRepository.latestOfSource(db, ctx, { sourceKind: 'CSV', sourceWorkspaceId: saved.sha256 }, '');
            }
            const scope: CsvScope = { kind: 'csv', version: 1, fileName, sha256: saved.sha256, shape: inspected.shape, sample: inspected.sample, columnValues };
            // The earlier import's mapping, when the file's columns are the same.
            let mapping: string | null = null;
            if (previous) {
                const prevMapping = parseMapping(previous);
                const prevScope = parseScope(previous);
                if (prevMapping && JSON.stringify(prevScope.shape.headers) === JSON.stringify(inspected.shape.headers)) mapping = JSON.stringify(prevMapping);
            }
            const row = await WorkImportRepository.create(db, ctx, {
                sourceKind: 'CSV',
                sourceWorkspaceId: previous ? previous.sourceWorkspaceId : saved.sha256,
                scopeEncrypted: JSON.stringify(scope),
                mappingEncrypted: mapping,
                csvFileId: saved.fileId,
                previousImportId: previous?.id ?? null,
            });
            await logEvent(db, ctx, {
                action: 'WORK_IMPORT_CREATED',
                entityType: 'WorkImport',
                entityId: row.id,
                details: 'Started a CSV import',
                detailsJson: { category: 'entity_lifecycle', entityName: 'WorkImport', operation: 'created' },
                metadata: { sourceKind: 'CSV', rows: inspected.shape.rowCount, bytes: inspected.shape.bytes, previousImportId: previous?.id ?? null },
            });
            return row.id;
        });
        return getWorkImport(ctx, id);
    } catch (err) {
        await deleteCsvFile(saved.fileId);
        throw err;
    }
}

/** A file's refusal, by the reader's code. */
function fileRefusal(reason: string): AppError {
    const details = { reason };
    switch (reason) {
        case 'IMPORT_CSV_FILE_EMPTY':
            return badRequest('The file is empty.', details);
        case 'IMPORT_CSV_FILE_TOO_LARGE':
            return badRequest('The file is larger than 10 MB.', details);
        case 'IMPORT_CSV_FILE_INCOMPLETE':
            return badRequest('The file did not arrive whole. Upload it again.', details);
        case 'IMPORT_CSV_FILE_NOT_TEXT':
            return badRequest('The file is not a text file. Save it as CSV first.', details);
        case 'IMPORT_CSV_ENCODING_MISMATCH':
            return badRequest('The file is not in the encoding it was read as.', details);
        case 'IMPORT_CSV_UNTERMINATED_QUOTE':
            return badRequest('A quoted cell is never closed, so the rows after it cannot be read.', details);
        case 'IMPORT_CSV_HEADER_EMPTY':
            return badRequest('The header row has an empty column name between named ones.', details);
        case 'IMPORT_CSV_TOO_MANY_COLUMNS':
            return badRequest('The file has more than 1,000 columns.', details);
        case 'IMPORT_CSV_TOO_MANY_ROWS':
            return badRequest('The file has more than 100,000 rows.', details);
        case 'IMPORT_CSV_NO_ROWS':
            return badRequest('The file has a header and no rows.', details);
        default:
            return badRequest('The file cannot be read.', details);
    }
}

// ─── Reads ─────────────────────────────────────────────────────────────────

export async function listWorkImports(ctx: RequestContext): Promise<WorkImportListItem[]> {
    await assertCanImport(ctx);
    return runInPmReadContext(ctx, async (db) => {
        const rows = await WorkImportRepository.list(db, ctx, 50);
        const people = await PmMemberRepository.partiesOf(db, ctx, [...new Set(rows.map((r) => r.startedByUserId))]);
        return rows.map((r) => {
            const outcome = parseOutcome(r.outcomeCountsJson);
            return {
                id: r.id,
                sourceKind: r.sourceKind,
                status: r.status,
                fileName: parseScope(r).fileName,
                createdAt: r.createdAt.toISOString(),
                completedAt: r.completedAt?.toISOString() ?? null,
                startedBy: { id: r.startedByUserId, name: people.get(r.startedByUserId)?.name ?? null },
                created: countOf(outcome?.counts, 'WORK_ITEM', 'CREATED'),
                refused: countOf(outcome?.counts, 'WORK_ITEM', 'REFUSED'),
            };
        });
    });
}

async function toDto(db: PrismaTx, ctx: RequestContext, row: WorkImportRow): Promise<WorkImportDto> {
    const scope = parseScope(row);
    const mapping = parseMapping(row);
    const target = mapping?.target ?? null;
    const cursor = parseCursor(row);
    const dry = parseDryRun(row.dryRunCountsJson);
    const outcome = parseOutcome(row.outcomeCountsJson);
    const people = await PmMemberRepository.partiesOf(db, ctx, [...new Set([row.startedByUserId, row.actingUserId])]);
    let project: WorkImportDto['project'] = null;
    const projectId = cursor?.projectId ?? (target?.kind === 'existing' ? target.projectId : null);
    if (projectId) {
        const p = await ProjectRepository.getAny(db, ctx, projectId);
        if (p) project = { id: p.id, keyPrefix: p.keyPrefix, name: p.name };
    }
    const total = dry?.rows ?? row.stagedCount;
    const done = cursor && (row.status === 'IMPORTING' || row.status === 'STOPPED' || row.status === 'FAILED' || row.status === 'COMPLETED')
        ? Math.min(total, cursor.phase === 'done' ? total : cursor.phase === 'items' ? cursor.ordinal : 0)
        : null;
    const undoUntil = row.completedAt ? new Date(row.completedAt.getTime() + IMPORT_LIMITS.undoDays * 86_400_000).toISOString() : null;
    return {
        id: row.id,
        sourceKind: row.sourceKind,
        status: row.status,
        version: row.version,
        createdAt: row.createdAt.toISOString(),
        checkedAt: row.checkedAt?.toISOString() ?? null,
        importStartedAt: row.importStartedAt?.toISOString() ?? null,
        completedAt: row.completedAt?.toISOString() ?? null,
        undoneAt: row.undoneAt?.toISOString() ?? null,
        undoUntil,
        failureCode: row.failureCode,
        file: {
            fileName: scope.fileName,
            encoding: scope.shape.encoding,
            encodingCertain: scope.shape.encodingCertain,
            delimiter: scope.shape.delimiter,
            headers: scope.shape.headers,
            rowCount: scope.shape.rowCount,
            bytes: scope.shape.bytes,
        },
        sample: scope.sample,
        columnValues: scope.columnValues,
        suggested: suggestColumns(scope.shape.headers),
        mapping,
        dryRun: dry ? { ...dry, values: scope.found ?? { statuses: [], types: [], priorities: [] } } : null,
        outcome,
        progress: done === null ? null : { done, total },
        undo: (row.status === 'UNDONE' && cursor?.undo) || null,
        startedBy: { id: row.startedByUserId, name: people.get(row.startedByUserId)?.name ?? null },
        actingUser: { id: row.actingUserId, name: people.get(row.actingUserId)?.name ?? null },
        previousImportId: row.previousImportId,
        project,
        undoConfirmation: project?.keyPrefix ?? null,
        viewer: viewerOf(row, ctx),
    };
}

export async function getWorkImport(ctx: RequestContext, id: string): Promise<WorkImportDto> {
    await assertCanImport(ctx, id);
    return runInPmReadContext(ctx, async (db) => toDto(db, ctx, await loadImport(db, ctx, id)));
}

export async function listImportPeople(ctx: RequestContext, id: string): Promise<ImportPersonDto[]> {
    await assertCanImport(ctx, id);
    return runInPmReadContext(ctx, async (db) => {
        await loadImport(db, ctx, id);
        const rows = await ImportPersonMatchRepository.list(db, ctx, id, 5_000);
        return rows.map((r) => ({
            sourceUserId: r.sourceUserId,
            name: r.displayNameEncrypted,
            suggestedUserId: r.basis === 'EMAIL' && !r.decidedByUserId ? r.matchedUserId : null,
            matchedUserId: r.matchedUserId,
            basis: r.basis,
            decided: r.decidedByUserId !== null,
        }));
    });
}

/** The staged rows of one outcome (or the planned refusals), 100 a page, names decrypted for the reader. */
export async function listImportEntities(
    ctx: RequestContext,
    id: string,
    query: { outcome: ImportEntityOutcome | 'PLANNED_REFUSED'; after?: number },
): Promise<{ rows: ImportStagedRowDto[]; next: number | null }> {
    await assertCanImport(ctx, id);
    const outcome = query.outcome;
    return runInPmReadContext(ctx, async (db) => {
        const row = await loadImport(db, ctx, id);
        const titleAt = parseMapping(row)?.columns.findIndex((c) => c.target === 'title') ?? -1;
        const page = await ImportStagedRepository.byOutcome(db, ctx, id, outcome, query.after ?? -1, 101, CSV_ROW_REFUSALS);
        const rows = page.slice(0, 100).map((r) => {
            const payload = JSON.parse(r.payloadEncrypted) as CsvStagedPayload;
            return {
                ordinal: r.ordinal,
                line: payload.line ?? null,
                title: titleAt >= 0 ? (payload.cells[titleAt] ?? '').slice(0, 200) : '',
                outcome: r.outcome,
                code: r.outcomeCode,
            };
        });
        return { rows, next: page.length > 100 ? rows[rows.length - 1]!.ordinal : null };
    });
}

/** Refused rows a page while the CSV is built, and the pages of the largest file (100,000 rows). */
const REFUSED_PAGE = 100;
const REFUSED_PAGES = 1_000;

/**
 * The refused rows as CSV: the line, the code and the row's cells, written by
 * Platform's CSV writer, which defuses a cell that opens like a formula. Audited
 * `IMPORT_EXPORTED` with the count alone.
 */
export async function refusedRowsCsv(ctx: RequestContext, id: string, locale: string): Promise<{ fileName: string; body: string }> {
    await assertCanImport(ctx, id);
    return runInPmContext(ctx, async (db) => {
        const row = await loadImport(db, ctx, id);
        const outcome = row.importStartedAt !== null ? ('REFUSED' as const) : ('PLANNED_REFUSED' as const);
        const out: string[][] = [];
        let after = -1;
        for (let n = 0; n < REFUSED_PAGES; n++) {
            // guardrail-allow: n+1 — a bounded walk of the refused rows, 100 a page.
            const page = await ImportStagedRepository.byOutcome(db, ctx, id, outcome, after, REFUSED_PAGE, CSV_ROW_REFUSALS);
            for (const r of page) {
                const payload = JSON.parse(r.payloadEncrypted) as CsvStagedPayload;
                out.push([String(payload.line), r.outcomeCode ?? '', ...payload.cells]);
            }
            if (page.length < REFUSED_PAGE) break;
            after = page[page.length - 1]!.ordinal;
        }
        await logEvent(db, ctx, {
            action: 'IMPORT_EXPORTED',
            entityType: 'WorkImport',
            entityId: id,
            details: 'Downloaded the refused rows of an import',
            detailsJson: { category: 'data_lifecycle', operation: 'exported', recordCount: out.length, model: 'ImportStagedEntity' },
        });
        return { fileName: `refused-${id}.csv`, body: csvForLocale(toCsv([['Line', 'Code', ...parseScope(row).shape.headers], ...out]), locale) };
    });
}

// ─── Mapping and people ────────────────────────────────────────────────────

/**
 * Save the mapping, on the import's version: every column
 * a target, the target project one the person may write (or a new one with a
 * prefix the workspace never held), statuses to the target team's states,
 * types to live types. A saved mapping asks for a new dry run.
 */
export async function setImportMapping(ctx: RequestContext, id: string, raw: unknown, version: number | undefined): Promise<WorkImportDto> {
    await assertCanImport(ctx, id);
    const parsed = CsvMappingSchema.safeParse(raw);
    if (!parsed.success) throw badRequest('The mapping is not valid.', { reason: 'MAPPING_INVALID', issues: parsed.error.issues.slice(0, 20).map((i) => ({ path: i.path, message: i.message })) });
    const mapping = parsed.data;
    return runInPmContext(ctx, async (db) => {
        const row = await loadImport(db, ctx, id, true);
        if (mapping.columns.length !== parseScope(row).shape.headers.length) throw badRequest('Map every column of the file.', { reason: 'MAPPING_INVALID' });
        if (row.importStartedAt !== null) throw new ConflictError('The mapping is changed only before the import starts.', { reason: 'IMPORT_STARTED' });
        await checkMappingTargets(db, ctx, row, mapping);
        await claimAct(db, ctx, row, ['MAPPING', 'CHECKED', 'FAILED'], version, { mappingEncrypted: JSON.stringify(mapping), status: 'MAPPING', failureCode: null, dryRunCountsJson: Prisma.DbNull }, (at) => new ConflictError('The mapping is changed only before the import starts.', { reason: 'IMPORT_STARTED', ...at }));
        await auditImport(db, ctx, row, 'WORK_IMPORT_MAPPING_SET', row.status, 'MAPPING', {
            columns: mapping.columns.length,
            statuses: Object.keys(mapping.statuses).length,
            types: Object.keys(mapping.types).length,
        });
        return toDto(db, ctx, (await WorkImportRepository.get(db, ctx, id))!);
    });
}

async function checkMappingTargets(db: PrismaTx, ctx: RequestContext, row: WorkImportRow, mapping: CsvMapping): Promise<void> {
    let teamId: string;
    if (mapping.target.kind === 'existing') {
        const project = await ProjectRepository.getVisible(db, ctx, await visibleProjects(ctx, db), mapping.target.projectId);
        if (!project || project.deletedAt) throw notFound('Project not found');
        if (project.archivedAt) throw new ConflictError('The project is archived and takes no import.', { reason: 'PROJECT_ARCHIVED' });
        teamId = project.teamId;
    } else {
        await assertPm(ctx, ['pm_projects', 'create'], 'WorkImport', row.id);
        if (!(await TeamRepository.getById(db, ctx, mapping.target.teamId))) throw notFound('Team not found');
        teamId = mapping.target.teamId;
        // A prefix the workspace held is never reused, unless this source's earlier import holds it.
        if (await ProjectRepository.prefixTaken(db, ctx, mapping.target.keyPrefix)) {
            const own = await ImportedEntityRepository.findMany(db, ctx, { sourceKind: row.sourceKind, sourceWorkspaceId: row.sourceWorkspaceId }, 'PROJECT', [CSV_PROJECT_ENTITY]);
            const holder = await ProjectRepository.projectIdForPrefix(db, ctx, mapping.target.keyPrefix);
            if (!own[0] || !holder || holder.projectId !== own[0].recordId) {
                throw new ConflictError(`The key prefix ${mapping.target.keyPrefix} is or was used in this workspace; prefixes are never reused.`, { reason: 'KEY_PREFIX_TAKEN' });
            }
        }
    }
    const states = new Set((await TeamRepository.listStates(db, ctx, teamId)).filter((s) => !s.archivedAt).map((s) => s.id));
    for (const stateId of Object.values(mapping.statuses)) if (!states.has(stateId)) throw badRequest('A status is mapped to a state of another team.', { reason: 'MAPPING_INVALID' });
    const types = new Set((await WorkItemTypeRepository.list(db, ctx)).map((t) => t.id));
    for (const typeId of [mapping.defaultTypeId, ...Object.values(mapping.types)]) if (!types.has(typeId)) throw badRequest('A type is not a live work item type.', { reason: 'MAPPING_INVALID' });
    if (mapping.defaults.assigneeId) {
        const active = await PmMemberRepository.activeUserIds(db, ctx, [mapping.defaults.assigneeId]);
        if (!active.has(mapping.defaults.assigneeId)) throw badRequest('The default assignee is not an active member.', { reason: 'MAPPING_INVALID' });
    }
}

/**
 * Confirm the people (decision 728): each source person a member (ACTIVE,
 * never a Guest) or Nobody. A suggestion is a decision only once confirmed.
 * Confirmed people ask for a new dry run, whose plan reads them.
 */
export async function setImportPeople(
    ctx: RequestContext,
    id: string,
    decisions: ReadonlyArray<{ sourceUserId: string; userId: string | null }>,
    version: number | undefined,
): Promise<WorkImportDto> {
    await assertCanImport(ctx, id);
    if (decisions.length > 5_000) throw badRequest('Too many people at once.');
    return runInPmContext(ctx, async (db) => {
        const row = await loadImport(db, ctx, id, true);
        const chosen = [...new Set(decisions.flatMap((d) => (d.userId ? [d.userId] : [])))];
        const members = await PmMemberRepository.activeUserIds(db, ctx, chosen);
        if (chosen.some((u) => !members.has(u))) throw badRequest('A chosen person is not an active member.', { reason: 'NOT_A_MEMBER' });
        await claimAct(db, ctx, row, ['MAPPING', 'CHECKED'], version, { status: 'MAPPING' }, (at) => new ConflictError('People are matched only before the import starts.', { reason: 'IMPORT_STARTED', ...at }));
        let decided = 0;
        for (const d of decisions) {
            // guardrail-allow: n+1 — one conditional write per decided person, at most 5,000 in one request.
            if (await ImportPersonMatchRepository.decide(db, ctx, id, d.sourceUserId, d.userId, d.userId ? 'CHOSEN' : 'NOBODY')) decided++;
        }
        await auditImport(db, ctx, row, 'WORK_IMPORT_PEOPLE_SET', row.status, 'MAPPING', { decided, matched: chosen.length });
        return toDto(db, ctx, (await WorkImportRepository.get(db, ctx, id))!);
    });
}

// ─── The acts ──────────────────────────────────────────────────────────────

/** "Start a dry run" (decision 731): the job reads the file (or the staged copy) and plans every row. */
export async function requestDryRun(ctx: RequestContext, id: string, version: number | undefined): Promise<WorkImportDto> {
    await assertCanImport(ctx, id);
    const dto = await runInPmContext(ctx, async (db) => {
        const row = await loadImport(db, ctx, id, true);
        if (!row.mappingEncrypted) throw new ConflictError('Map the columns of the file first.', { reason: 'MAPPING_MISSING' });
        if (row.importStartedAt !== null) throw new ConflictError('The import has started.', { reason: 'IMPORT_STARTED' });
        await claimAct(db, ctx, row, ['MAPPING', 'CHECKED', 'FAILED'], version, { status: 'CHECKING', actingUserId: ctx.userId, failureCode: null, progressedAt: new Date() }, (at) => new ConflictError('A dry run starts before the import does.', { reason: 'IMPORT_STARTED', ...at }));
        await auditImport(db, ctx, row, 'WORK_IMPORT_DRY_RUN_STARTED', row.status, 'CHECKING');
        return toDto(db, ctx, (await WorkImportRepository.get(db, ctx, id))!);
    });
    await enqueue('pm-import-dry-run', { tenantId: ctx.tenantId, importId: id }, { jobId: importJobId(id, 'dry') });
    return dto;
}

/**
 * "Import" : only after a dry run, with every person
 * decided and no open item missing a required field (decision 738), within
 * the item bound (decision 740). The chain starts as the person who asked.
 */
export async function startImport(ctx: RequestContext, id: string, version: number | undefined): Promise<WorkImportDto> {
    await assertCanImport(ctx, id);
    const dto = await runInPmContext(ctx, async (db) => {
        const row = await loadImport(db, ctx, id, true);
        const dry = parseDryRun(row.dryRunCountsJson);
        if (row.status === 'CHECKED' && dry) {
            if (dry.blocking > 0) throw new ConflictError('Some open items miss a field their type requires. Map a value or give a default first.', { reason: 'FIELD_SET_UNMET', count: dry.blocking });
            if (dry.rows > IMPORT_LIMITS.maxItems) throw new AppError('An import holds at most 100,000 items.', 'UNPROCESSABLE_ENTITY', 422, true, { reason: 'IMPORT_SCOPE_TOO_LARGE', count: dry.rows });
            const undecided = (await ImportPersonMatchRepository.list(db, ctx, id, 5_000)).filter((p) => !p.decidedByUserId).length;
            if (undecided > 0) throw new ConflictError('Confirm who each person of the file is first.', { reason: 'PEOPLE_UNDECIDED', count: undecided });
        }
        const cursor: ImportCursor = { phase: 'project', ordinal: 0, projectId: null };
        await claimAct(
            db,
            ctx,
            row,
            ['CHECKED'],
            version,
            { status: 'IMPORTING', actingUserId: ctx.userId, importStartedAt: new Date(), progressedAt: new Date(), cursorJson: cursor as object, outcomeCountsJson: { counts: {}, refused: {}, peopleGone: 0 } },
            (at) => new ConflictError('An import starts after its dry run.', { reason: 'NOT_CHECKED', ...at }),
        );
        await auditImport(db, ctx, row, 'WORK_IMPORT_STARTED', row.status, 'IMPORTING', { rows: dry?.rows ?? 0 });
        return toDto(db, ctx, (await WorkImportRepository.get(db, ctx, id))!);
    });
    await enqueue('pm-import-write', { tenantId: ctx.tenantId, importId: id, ordinal: -1 }, { jobId: importJobId(id, 'project') });
    return dto;
}

/** "Stop": the next chunk does not start. */
export async function stopImport(ctx: RequestContext, id: string, version: number | undefined): Promise<WorkImportDto> {
    await assertCanImport(ctx, id);
    return runInPmContext(ctx, async (db) => {
        const row = await loadImport(db, ctx, id, true);
        await claimAct(db, ctx, row, ['IMPORTING'], version, { status: 'STOPPED', stoppedByUserId: ctx.userId }, (at) => new ConflictError('Only a running import is stopped.', { reason: 'NOT_IMPORTING', ...at }));
        await auditImport(db, ctx, row, 'WORK_IMPORT_STOPPED', row.status, 'STOPPED');
        return toDto(db, ctx, (await WorkImportRepository.get(db, ctx, id))!);
    });
}

/**
 * "Resume": from the cursor, as the person resuming, who
 * acts for the import from now on (audited). A chunk a failure interrupted
 * left nothing; the next starts at the same staged row.
 */
export async function resumeImport(ctx: RequestContext, id: string, version: number | undefined): Promise<WorkImportDto> {
    await assertCanImport(ctx, id);
    let next: ImportCursor | null = null;
    const dto = await runInPmContext(ctx, async (db) => {
        const row = await loadImport(db, ctx, id, true);
        if (row.importStartedAt === null) throw new ConflictError('The import has not started. Start a dry run.', { reason: 'NOT_STARTED' });
        next = parseCursor(row);
        // An undo that failed resumes as an undo.
        const to: WorkImportStatus = next?.phase === 'undo' ? 'UNDOING' : 'IMPORTING';
        if (to === 'UNDOING') await assertCanDeleteImported(ctx, id);
        await claimAct(db, ctx, row, ['STOPPED', 'FAILED'], version, { status: to, actingUserId: ctx.userId, failureCode: null, progressedAt: new Date() }, (at) => new ConflictError('Only a stopped or failed import is resumed.', { reason: 'NOT_RESUMABLE', ...at }));
        await auditImport(db, ctx, row, 'WORK_IMPORT_RESUMED', row.status, to, { resumedByUserId: ctx.userId, previousActorUserId: row.actingUserId });
        return toDto(db, ctx, (await WorkImportRepository.get(db, ctx, id))!);
    });
    const c = next as ImportCursor | null;
    if (c?.phase === 'undo') {
        await enqueue('pm-import-undo', { tenantId: ctx.tenantId, importId: id }, { jobId: importJobId(id, `undor${Date.now()}`) });
        return dto;
    }
    const ordinal = c && c.phase === 'items' ? c.ordinal : -1;
    await enqueue('pm-import-write', { tenantId: ctx.tenantId, importId: id, ordinal }, { jobId: importJobId(id, `${ordinal < 0 ? 'project' : ordinal}r${Date.now()}`) });
    return dto;
}

/** "Cancel" before importing: the staged copy and the file deleted at once (decision 731). */
export async function cancelImport(ctx: RequestContext, id: string, version: number | undefined): Promise<WorkImportDto> {
    await assertCanImport(ctx, id);
    let fileId: string | null = null;
    const dto = await runInPmContext(ctx, async (db) => {
        const row = await loadImport(db, ctx, id, true);
        if (row.importStartedAt !== null) throw new ConflictError('An import that has started is stopped or undone, not cancelled.', { reason: 'IMPORT_STARTED' });
        fileId = row.csvFileId;
        await claimAct(db, ctx, row, ['MAPPING', 'CHECKED', 'FAILED'], version, { status: 'CANCELLED', csvFileId: null, stagedPurgedAt: new Date(), failureCode: null }, (at) => new ConflictError('Only an import that has not started is cancelled.', { reason: 'IMPORT_STARTED', ...at }));
        await ImportStagedRepository.deleteFor(db, ctx, id);
        await ImportPersonMatchRepository.replace(db, ctx, id, []);
        await auditImport(db, ctx, row, 'WORK_IMPORT_CANCELLED', row.status, 'CANCELLED');
        return toDto(db, ctx, (await WorkImportRepository.get(db, ctx, id))!);
    });
    if (fileId) await deleteCsvFile(fileId);
    return dto;
}

/**
 * "Undo import" (decision 733), within 30 days of completion, with a typed
 * confirmation (the project's key prefix): the import's created items are
 * soft-deleted as one group, kept and listed where someone changed them.
 */
export async function undoImport(ctx: RequestContext, id: string, input: { confirmation: string }, version: number | undefined): Promise<WorkImportDto> {
    await assertCanImport(ctx, id);
    await assertCanDeleteImported(ctx, id);
    const dto = await runInPmContext(ctx, async (db) => {
        const row = await loadImport(db, ctx, id, true);
        const current = await toDto(db, ctx, row);
        if (!current.viewer.undo && row.status === 'COMPLETED') throw new ConflictError('An import is undone within 30 days of completing.', { reason: 'UNDO_EXPIRED' });
        if (!current.undoConfirmation || input.confirmation.trim().toUpperCase() !== current.undoConfirmation) {
            throw badRequest('Type the key of the project to confirm.', { reason: 'CONFIRMATION_MISMATCH' });
        }
        const cursor: ImportCursor = { ...(parseCursor(row) ?? { phase: 'done', ordinal: 0 }), phase: 'undo', undo: { deleted: 0, kept: 0, projectDeleted: false } };
        await claimAct(
            db,
            ctx,
            row,
            ['COMPLETED'],
            version,
            { status: 'UNDOING', actingUserId: ctx.userId, undoneByUserId: ctx.userId, deletionId: randomUUID(), cursorJson: cursor as object, progressedAt: new Date() },
            (at) => new ConflictError('Only a completed import is undone.', { reason: 'NOT_COMPLETED', ...at }),
        );
        await auditImport(db, ctx, row, 'WORK_IMPORT_UNDO_STARTED', row.status, 'UNDOING');
        return toDto(db, ctx, (await WorkImportRepository.get(db, ctx, id))!);
    });
    await enqueue('pm-import-undo', { tenantId: ctx.tenantId, importId: id }, { jobId: importJobId(id, 'undo') });
    return dto;
}
