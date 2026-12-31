/**
 * The import's jobs (Islestone modules A39a and A39d; Islestone's
 * `usecases/import/import-run.ts`, sub-phases 5.5a and 5.5b, same licensor; its
 * owner decisions 730, 731, 733, 735 and 740).
 *
 *   - `pm-import-dry-run`: reads the file once into the encrypted staged copy
 *     (then deletes it), plans every row against the mapping and what this
 *     source already wrote (`ImportedEntity`), and writes nothing of the
 *     workspace but the staged rows and the counts.
 *   - `pm-import-write`: one chunk (the project, then at most 100 items or 30
 *     seconds) in one transaction in the project's write queue, the graph lock
 *     first, `app.import_id` set so the transition trigger marks each insert
 *     row as an arrival (decision 730); each written thing recorded in
 *     `ImportedEntity` in the same transaction; then the next chunk. The
 *     outcome counts equal the dry run's.
 *   - `pm-import-undo`: the import's created items soft-deleted as one group,
 *     kept where someone changed them (decision 733).
 *   - `pm-import-watchdog`, `pm-import-staged-purge`: the chain's restart and
 *     the staged copy's 30 days, one workspace at a time.
 *
 * Every job acts as the person who last started the import, re-resolved each
 * time (`resolveMemberContext`); a person gone or without the keys stops it
 * `FAILED` (`IMPORTER_GONE`, `IMPORTER_REFUSED`), never a fall back to the
 * system user.
 *
 * What an import tells: change notices, search vectors and audit entries as any
 * write does, and ONE bell when it ends. No other bell, email, automation event
 * or calendar push (decisions 129 and 734), whatever it writes.
 *
 * What the jobs share with a tracker's source is `import-chain.ts`; what only a
 * tracker needs (reading it, its cycles and milestones, its links and
 * attachments) is `import-issue-run.ts`. While its own switch (`PM_IMPORT_JIRA`,
 * `PM_IMPORT_LINEAR`) is closed an import waits where it is, as every import does
 * while `PM_IMPORTS` is.
 */
import type { ImportEntityKind, ImportEntityOutcome, WorkImportStatus } from '@prisma/client';

import { buildTenantSystemJobContext, ensureTenantSystemUser, resolveMemberContext } from '@/app-layer/context-system';
import { keyAt, keyBetween } from '@/app-layer/domain/pm/fractional-index';
import { logEvent } from '@/app-layer/events/audit';
import { enqueue } from '@/app-layer/jobs/queue';
import { mayDeleteImported, missingImportKey } from '@/app-layer/policies/pm/import';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { CustomFieldRepository } from '@/app-layer/repositories/pm/CustomFieldRepository';
import {
    ImportedChangeRepository,
    ImportedEntityRepository,
    ImportStagedRepository,
    markTransactionImport,
    WorkImportRepository,
    type ImportedChangeInsert,
    type ImportedEntityRow,
    type WorkImportRow,
} from '@/app-layer/repositories/pm/ImportRepository';
import { LabelRepository } from '@/app-layer/repositories/pm/LabelRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { TimeEntryRepository } from '@/app-layer/repositories/pm/TimeEntryRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { AppError, ConflictError, internal, notFound } from '@/lib/errors/types';
import { logger } from '@/lib/observability/logger';
import { runInPmContext } from '@/lib/pm/db-context';
import { addCount, countOf, IMPORT_LIMITS, mergeCounts, normaliseCounts, parseCounts, type ImportCounts } from '@/lib/pm/import/counts';
import { foldValue, type CsvMapping } from '@/lib/pm/import/csv-mapping';
import { importJobId } from '@/lib/pm/import/job-id';
import { isPmImportKindOpen, isPmImportsOpen } from '@/lib/pm/import/switch';
import { sanitizePlainText } from '@/lib/security/sanitize';

import { ringImportEnded } from './bells';
import {
    CHUNK_TX,
    copyOf,
    enqueueImportChunk,
    ImportStopped,
    itemOutcome,
    loadCatalogue,
    lockChain,
    matchPeople,
    NumberPlan,
    PARENT_DROPPED,
    peopleDecisions,
    PLAN_PAGE,
    peopleOfPlan,
    planProject,
    predictPage,
    projectOutcome,
    readAllStaged,
    REFUSAL_CODES,
    sha256,
    sourceOf,
    STAGE_PAGE,
    type Catalogue,
    type ChunkRow,
    type ImportJobResult,
    type ItemAdapter,
} from './import-chain';
import {
    csvRowIdentity,
    csvRowPeople,
    csvRowTitle,
    csvRowValues,
    orderCsvRows,
    parentIdentity,
    parentNames,
    planCsvRow,
    type CsvRowIdentity,
    type CsvStagedPayload,
    type PlannedComment,
    type PlannedItem,
} from './import-csv-plan';
import { noteFirstItemOf } from './first-item';
import { CsvFileRefused, csvFileExists, deleteCsvFile, readCsvRecords } from './import-csv-source';
import { importFailureOf, issueAttachmentsChunk, issueDryRun, issueItemAdapter, issueProjectExtrasInTx, issueRelationsChunk, type IssueSource } from './import-issue-run';
import { JIRA_SOURCE } from './import-jira-run';
import { LINEAR_SOURCE } from './import-linear-run';
import { itemTextFromInput, NO_MENTIONS } from './item-text';
import { createImportedProjectInTx, setImportedProjectDeletedInTx } from './project';
import { inProjectSequenceQueue } from './project-sequence-queue';
import { parseCursor, parseOutcome, parseScope, parseTargetMapping, projectEntityIdOf, targetProjectOf, type CsvScope, type ImportCursor, type TargetMapping } from './work-import';
import { createWorkItemInTx, giveNumberBackInTx, softDeleteImportedItemsInTx, updateImportedWorkItemInTx } from './work-item';
import { addImportedCommentInTx } from './work-item-collab';
import { lockWorkItemGraph } from './work-item-graph-lock';
import { inWorkItemGraphQueue } from './work-item-graph-queue';

/** Imports this process is importing at once (decision 740: three in the deployment, which runs one worker). */
const running = new Set<string>();

/** The tracker an import reads. */
function issueSourceOf(row: Pick<WorkImportRow, 'sourceKind'>): IssueSource {
    if (row.sourceKind === 'CSV') throw internal('A file is not a tracker');
    return (row.sourceKind === 'JIRA' ? JIRA_SOURCE : LINEAR_SOURCE) as IssueSource;
}

// ─── Who acts ──────────────────────────────────────────────────────────────

async function readImportAsSystem(tenantId: string, importId: string): Promise<WorkImportRow | null> {
    const sys = await buildTenantSystemJobContext({ tenantId, job: 'pm-import' });
    return runInPmContext(sys, (db) => WorkImportRepository.get(db, sys, importId));
}

/** The person who last started the import, re-resolved; null when gone or without the keys, after failing it. */
async function actingContext(row: WorkImportRow, tenantId: string, job: string, createsProject: boolean): Promise<RequestContext | null> {
    const ctx = await resolveMemberContext({ tenantId, userId: row.actingUserId, job, discriminator: row.id });
    if (!ctx) {
        await failImport(tenantId, row.id, 'IMPORTER_GONE');
        return null;
    }
    const missing = missingImportKey(ctx, { createsProject, tracker: row.sourceKind !== 'CSV' });
    if (missing) {
        await failImport(tenantId, row.id, 'IMPORTER_REFUSED', { missingKey: missing });
        return null;
    }
    return ctx;
}

/**
 * Stop the import `FAILED` with a code written as the
 * workspace's system user (the person may be gone), audited, and the bells
 * after the commit. A dry run that fails leaves an import that may be
 * dry-run again; an import that fails is resumed from its cursor.
 */
async function failImport(tenantId: string, importId: string, code: string, metadata: Record<string, unknown> = {}): Promise<void> {
    const sys = await buildTenantSystemJobContext({ tenantId, job: 'pm-import-failed' });
    const row = await runInPmContext(sys, async (db) => {
        const current = await WorkImportRepository.lock(db, sys, importId);
        if (!current) return null;
        const ok = await WorkImportRepository.claim(db, sys, importId, ['CHECKING', 'IMPORTING', 'UNDOING'], { status: 'FAILED', failureCode: code, progressedAt: new Date() }, { bump: true });
        if (!ok) return null;
        await logEvent(db, sys, {
            action: 'WORK_IMPORT_FAILED',
            entityType: 'WorkImport',
            entityId: importId,
            details: `An import stopped: ${code}`,
            detailsJson: { category: 'status_change', entityName: 'WorkImport', fromStatus: current.status, toStatus: 'FAILED', reason: code },
            metadata,
        });
        return current;
    });
    if (!row) return;
    logger.warn('import failed', { component: 'pm-imports', code, importId });
    await ringImportEnded(sys, { importId, userIds: [row.startedByUserId, row.actingUserId], outcome: { kind: 'FAILED', code } });
}

/** The reason an error carries, or `WRITE_REFUSED`: a code, never its message, which may quote the file or the source. */
function codeOf(err: unknown): string {
    if (err instanceof CsvFileRefused || err instanceof ImportStopped) return err.reason;
    const source = importFailureOf(err);
    if (source) return source;
    const reason = (err as { details?: { reason?: unknown } } | null)?.details?.reason;
    return typeof reason === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(reason) ? reason : 'WRITE_REFUSED';
}

/** Plain text cut to what item text holds: at most 30,000 characters and 2,000 lines. */
function cutImportedText(text: string): string {
    let out = text.length > 30_000 ? text.slice(0, 30_000) : text;
    const lines = out.split('\n');
    if (lines.length > 2_000) out = lines.slice(0, 2_000).join('\n');
    return out;
}

// ─── The dry run ───────────────────────────────────────────────────────────

/** Read the file into the staged copy, in the file's order, then delete it (decision 731). */
async function stageFile(ctx: RequestContext, row: WorkImportRow, scope: CsvScope): Promise<number | null> {
    if (!row.csvFileId || !(await csvFileExists(row.csvFileId))) return null;
    // A dry run interrupted while staging left a part: begin again.
    await runInPmContext(ctx, (db) => ImportStagedRepository.deleteFor(db, ctx, row.id));
    let ordinal = 0;
    let header = true;
    let batch: Parameters<typeof ImportStagedRepository.insertMany>[3][number][] = [];
    const flush = async () => {
        if (batch.length === 0) return;
        const rows = batch;
        batch = [];
        await runInPmContext(ctx, (db) => ImportStagedRepository.insertMany(db, ctx, row.id, rows));
    };
    await readCsvRecords(row.csvFileId, scope.shape, async (records) => {
        for (const r of records) {
            if (header) {
                header = false;
                continue;
            }
            const payload: CsvStagedPayload = { line: r.line, cells: r.cells };
            const text = JSON.stringify(payload);
            batch.push({ ordinal, entityKind: 'WORK_ITEM', sourceEntityId: `line:${r.line}`, payloadEncrypted: text, contentHash: sha256(text) });
            ordinal++;
            if (batch.length >= STAGE_PAGE) await flush();
        }
    });
    await flush();
    return ordinal;
}

/** Each staged row as the order pass needs it. */
interface IndexedRow {
    id: string;
    line: number;
    ident: CsvRowIdentity;
    title: string;
}

/**
 * The dry run (decision 731): stage the file if not yet, order and plan
 * every row, count what the import will do. Writes nothing of the
 * workspace but the staged rows, the people's suggestions and the counts.
 */
export async function processImportDryRun(payload: { tenantId: string; importId: string }): Promise<ImportJobResult> {
    // Closed: the chain stops here; the watchdog restarts it once imports open again.
    if (!isPmImportsOpen()) return { importId: payload.importId, outcome: 'skipped', rows: 0 };
    const row = await readImportAsSystem(payload.tenantId, payload.importId);
    if (!row || row.status !== 'CHECKING') return { importId: payload.importId, outcome: 'skipped', rows: 0 };
    if (!isPmImportKindOpen(row.sourceKind)) return { importId: row.id, outcome: 'skipped', rows: 0 };
    const mapping = parseTargetMapping(row);
    if (!mapping) {
        await failImport(payload.tenantId, row.id, 'MAPPING_MISSING');
        return { importId: row.id, outcome: 'failed', rows: 0 };
    }
    const ctx = await actingContext(row, payload.tenantId, 'pm-import-dry-run', mapping.target.kind === 'new');
    if (!ctx) return { importId: row.id, outcome: 'failed', rows: 0 };
    try {
        if (!('kind' in mapping)) return { importId: row.id, outcome: 'done', rows: await dryRun(ctx, row, mapping) };
        // A source that asked for a pause (429) is read on by the job enqueued for after it.
        const rows = await issueDryRun(ctx, row, mapping, issueSourceOf(row));
        return rows === 'waiting' ? { importId: row.id, outcome: 'waiting', rows: 0 } : { importId: row.id, outcome: 'done', rows };
    } catch (err) {
        logger.warn('import dry run failed', { component: 'pm-imports', importId: row.id, code: codeOf(err), error: err instanceof Error ? err.name : 'unknown' });
        await failImport(payload.tenantId, row.id, codeOf(err));
        return { importId: row.id, outcome: 'failed', rows: 0 };
    }
}

async function dryRun(ctx: RequestContext, row: WorkImportRow, mapping: CsvMapping): Promise<number> {
    const scope = parseScope(row);
    let staged = row.stagedCount;
    if (staged === 0) {
        const n = await stageFile(ctx, row, scope);
        if (n === null) throw new ConflictError('The file of the import is no longer kept. Upload it again.', { reason: 'FILE_GONE' });
        staged = n;
        const fileId = row.csvFileId;
        await runInPmContext(ctx, (db) => WorkImportRepository.claim(db, ctx, row.id, ['CHECKING'], { stagedCount: staged, csvFileId: null, progressedAt: new Date() }));
        if (fileId) await deleteCsvFile(fileId);
    }
    if (staged > IMPORT_LIMITS.maxItems) throw new AppError('An import holds at most 100,000 items.', 'UNPROCESSABLE_ENTITY', 422, true, { reason: 'IMPORT_SCOPE_TOO_LARGE', count: staged });

    // Pass A: identities, people and the values the mapping can map, in the current order.
    const target = mapping.target;
    const personFields =
        target.kind === 'existing'
            ? new Set((await runInPmContext(ctx, (db) => CustomFieldRepository.listFields(db, ctx, target.projectId))).filter((f) => f.type === 'PERSON').map((f) => f.id))
            : new Set<string>();
    const people = new Map<string, { written: string; email: string | null }>();
    // The columns the mapping leaves, by how many rows hold a value there (f4): named before the import starts.
    const left = mapping.columns.flatMap((c, i) => (c.target === 'ignore' ? [i] : []));
    const held: Record<string, number> = {};
    /** Of the rows made: those whose estimate their team has no unit for, and the values their type hides. */
    const leftOut = { estimates: 0, hidden: 0 };
    const found = { statuses: new Map<string, string>(), types: new Map<string, string>(), priorities: new Map<string, string>() };
    const index = await readAllStaged<IndexedRow>(ctx, row.id, (r) => {
        for (const p of csvRowPeople(r.payload.cells, mapping, personFields)) if (!people.has(p.id)) people.set(p.id, { written: p.written, email: p.written });
        const v = csvRowValues(r.payload.cells, mapping);
        if (v.status && found.statuses.size < 200 && !found.statuses.has(v.status)) found.statuses.set(v.status, v.status);
        if (v.type && found.types.size < 200 && !found.types.has(v.type)) found.types.set(v.type, v.type);
        if (v.priority && found.priorities.size < 200 && !found.priorities.has(v.priority)) found.priorities.set(v.priority, v.priority);
        for (const i of left) if (r.payload.cells[i]?.trim()) held[i] = (held[i] ?? 0) + 1;
        return { id: r.id, line: r.payload.line, ident: csvRowIdentity(r.payload.cells, mapping), title: csvRowTitle(r.payload.cells, mapping) };
    });
    // Back to the file's order before ordering again (a mapping changed since keeps no earlier order).
    index.sort((a, b) => a.line - b.line);
    await runInPmContext(ctx, (db) => matchPeople(db, ctx, row, targetProjectOf(mapping), people));

    // The write order: parents first (decision 731), duplicates refused.
    const order = orderCsvRows(index.map((r) => ({ sourceEntityId: r.ident.sourceEntityId, names: r.ident.names, title: r.title, parentRef: r.ident.parentRef, refused: false, keyNumber: r.ident.keyNumber })));
    const position = new Array<number>(index.length);
    order.order.forEach((fileIndex, ord) => {
        position[fileIndex] = ord;
    });
    await runInPmContext(
        ctx,
        async (db) => {
            await ImportStagedRepository.reorder(
                db,
                ctx,
                row.id,
                index.map((r, i) => ({
                    id: r.id,
                    ordinal: position[i]!,
                    sourceEntityId: order.duplicate[i] ? `dup:${r.line}` : r.ident.sourceEntityId,
                    parentSourceEntityId: parentIdentity(order.parentOf[i], index),
                })),
            );
            await ImportStagedRepository.clearOutcomes(db, ctx, row.id);
        },
        { timeout: 120_000 },
    );

    // Pass B: each row's plan, in the write order.
    const decisions = await runInPmContext(ctx, (db) => peopleDecisions(db, ctx, row.id));
    const cat = await runInPmContext(ctx, (db) => loadCatalogue(db, ctx, row, mapping, decisions));
    const counts: ImportCounts = {};
    const refused: Record<string, number> = {};
    const notes: Record<string, number> = {};
    const numbers = new NumberPlan(cat);
    let blocking = 0;
    const labels = new Map<string, string>();
    const notWritten = new Set<number>();
    /** Rows whose item is here in another project: no parent of an item made in this one. */
    const elsewhere = new Set<number>();
    const byOrdinal = order.order;
    let from = 0;
    if (cat.projectPlan) addCount(counts, 'PROJECT', projectOutcome(cat.projectPlan));
    for (;;) {
        // guardrail-allow: n+1 — the plan's walk, 100 staged rows a page, each page's records read in one batch.
        const page = await runInPmContext(ctx, (db) => ImportStagedRepository.page(db, ctx, row.id, from, PLAN_PAGE));
        if (page.length === 0) break;
        const codes: Array<{ ordinal: number; outcome: null; code: string | null }> = [];
        const planned: Array<{ at: number; fileIndex: number; plan: PlannedItem; ident: CsvRowIdentity }> = [];
        for (const r of page) {
            const fileIndex = byOrdinal[r.ordinal]!;
            const p = JSON.parse(r.payloadEncrypted) as CsvStagedPayload;
            if (order.duplicate[fileIndex]) {
                codes.push({ ordinal: r.ordinal, outcome: null, code: 'DUPLICATE_ROW' });
                notWritten.add(fileIndex);
                continue;
            }
            const plan = planCsvRow(p.cells, cat.headerCount, mapping, cat.pctx, r.sourceEntityId);
            if (!plan.ok) {
                codes.push({ ordinal: r.ordinal, outcome: null, code: plan.code });
                notWritten.add(fileIndex);
                continue;
            }
            const parent = order.parentOf[fileIndex] ?? null;
            const note = order.notes[fileIndex] ?? (parent !== null && notWritten.has(parent) ? 'PARENT_REFUSED' : null);
            codes.push({ ordinal: r.ordinal, outcome: null, code: note });
            planned.push({ at: codes.length - 1, fileIndex, plan: plan.item, ident: index[fileIndex]!.ident });
        }
        // What this source already wrote, and those items as they are now.
        const predicted = await runInPmContext(ctx, (db) => predictPage(db, ctx, row, cat, planned.map((x) => ({ sourceEntityId: x.ident.sourceEntityId, plan: x.plan }))));
        planned.forEach((x, i) => {
            const outcome = predicted.items[i]!;
            addCount(counts, 'WORK_ITEM', outcome);
            if (predicted.elsewhere[i]) elsewhere.add(x.fileIndex);
            if (outcome === 'SKIPPED') {
                notWritten.add(x.fileIndex);
                addCount(counts, 'COMMENT', 'SKIPPED', x.plan.comments.length);
            } else {
                for (const c of x.plan.comments) addCount(counts, 'COMMENT', predicted.comments.has(c.sourceEntityId) ? 'UNCHANGED' : 'CREATED');
            }
            if (outcome === 'CREATED') {
                leftOut.estimates += x.plan.leftOut?.estimate ? 1 : 0;
                leftOut.hidden += x.plan.leftOut?.hidden ?? 0;
                for (const l of x.plan.labels) if (!labels.has(foldValue(l))) labels.set(foldValue(l), l);
                numbers.take(x.ident, predicted.given[i]!);
                const parent = order.parentOf[x.fileIndex] ?? null;
                if (parent !== null && elsewhere.has(parent)) codes[x.at]!.code ??= 'PARENT_ELSEWHERE';
            }
        });
        for (const c of codes) {
            if (!c.code) continue;
            if (REFUSAL_CODES.has(c.code)) {
                refused[c.code] = (refused[c.code] ?? 0) + 1;
                addCount(counts, 'WORK_ITEM', 'REFUSED');
                if (c.code === 'FIELD_SET_UNMET') blocking++;
            } else {
                notes[c.code] = (notes[c.code] ?? 0) + 1;
            }
        }
        await runInPmContext(ctx, (db) => ImportStagedRepository.setOutcomes(db, ctx, row.id, codes));
        from = page[page.length - 1]!.ordinal + 1;
    }
    // The labels the created items name (decision 731): an existing one is reused.
    const existing = await runInPmContext(ctx, (db) => LabelRepository.list(db, ctx, { teamId: cat.teamId }));
    const live = new Set(existing.map((l) => foldValue(l.name)));
    for (const folded of labels.keys()) addCount(counts, 'LABEL', live.has(folded) ? 'UNCHANGED' : 'CREATED');

    const privateTo = await runInPmContext(ctx, (db) => peopleOfPlan(db, ctx, cat.projectPlan));
    const summary = { counts: normaliseCounts(counts), refused, notes, keys: numbers.keys, rows: staged, blocking, notImported: leftOut, held, privateTo };
    const nextScope: CsvScope = {
        ...scope,
        found: { statuses: [...found.statuses.values()].sort(), types: [...found.types.values()].sort(), priorities: [...found.priorities.values()].sort() },
    };
    const done = await runInPmContext(ctx, async (db) => {
        const ok = await WorkImportRepository.claim(
            db,
            ctx,
            row.id,
            ['CHECKING'],
            { status: 'CHECKED', checkedAt: new Date(), progressedAt: new Date(), dryRunCountsJson: summary, scopeEncrypted: JSON.stringify(nextScope) },
            { bump: true },
        );
        if (ok) {
            await logEvent(db, ctx, {
                action: 'WORK_IMPORT_DRY_RUN_COMPLETED',
                entityType: 'WorkImport',
                entityId: row.id,
                details: 'An import\'s dry run finished',
                detailsJson: { category: 'status_change', entityName: 'WorkImport', fromStatus: 'CHECKING', toStatus: 'CHECKED' },
                metadata: { rows: staged, created: countOf(summary.counts, 'WORK_ITEM', 'CREATED'), refused: countOf(summary.counts, 'WORK_ITEM', 'REFUSED'), blocking },
            });
        }
        return ok;
    });
    return done ? staged : 0;
}

// ─── The import ────────────────────────────────────────────────────────────

export async function processImportWrite(payload: { tenantId: string; importId: string; ordinal: number }): Promise<ImportJobResult> {
    // Closed: the chain stops here; the watchdog restarts it once imports open again.
    if (!isPmImportsOpen()) return { importId: payload.importId, outcome: 'skipped', rows: 0 };
    const row = await readImportAsSystem(payload.tenantId, payload.importId);
    if (!row || row.status !== 'IMPORTING') return { importId: payload.importId, outcome: 'skipped', rows: 0 };
    const cursor = parseCursor(row);
    const expected = !cursor || cursor.phase === 'project' ? -1 : cursor.ordinal;
    // A duplicate or a stale chunk (the watchdog's, a resume's): the chain is elsewhere.
    if (!cursor || cursor.phase === 'done' || cursor.phase === 'undo' || payload.ordinal !== expected) return { importId: row.id, outcome: 'skipped', rows: 0 };
    if (!running.has(row.id) && running.size >= IMPORT_LIMITS.maxConcurrentInDeployment) {
        await enqueueImportChunk(payload.tenantId, row.id, payload.ordinal, { delay: 30_000, suffix: `w${Date.now()}` });
        return { importId: row.id, outcome: 'waiting', rows: 0 };
    }
    running.add(row.id);
    try {
        if (!isPmImportKindOpen(row.sourceKind)) return { importId: row.id, outcome: 'skipped', rows: 0 };
        const mapping = parseTargetMapping(row);
        if (!mapping) {
            await failImport(payload.tenantId, row.id, 'MAPPING_MISSING');
            return { importId: row.id, outcome: 'failed', rows: 0 };
        }
        const ctx = await actingContext(row, payload.tenantId, 'pm-import-write', mapping.target.kind === 'new');
        if (!ctx) return { importId: row.id, outcome: 'failed', rows: 0 };
        const r = cursor.phase === 'project' ? await projectPhase(ctx, row, mapping) : await itemsChunk(ctx, row, mapping, cursor);
        return { importId: row.id, ...r };
    } catch (err) {
        logger.warn('import chunk failed', { component: 'pm-imports', importId: row.id, code: codeOf(err), error: err instanceof Error ? err.name : 'unknown' });
        await failImport(payload.tenantId, row.id, codeOf(err));
        return { importId: row.id, outcome: 'failed', rows: 0 };
    } finally {
        running.delete(row.id);
    }
}

/** The first chunk: the project (decision 725; {@link planProject}). A new one is created, or this source's earlier one gone on with. */
async function projectPhase(ctx: RequestContext, row: WorkImportRow, mapping: TargetMapping): Promise<Omit<ImportJobResult, 'importId'>> {
    const outcome = await runInPmContext(
        ctx,
        async (db) => {
            const locked = await lockChain(db, ctx, row.id, 'project', 0);
            if (!locked) return null;
            await markTransactionImport(db, row.id);
            const counts: ImportCounts = {};
            let projectId: string;
            let made: Pick<ImportCursor, 'madeProject' | 'numbersFrom'> = {};
            if (mapping.target.kind === 'existing') {
                projectId = mapping.target.projectId;
            } else {
                const plan = await planProject(db, ctx, row, mapping.target);
                if (plan.refusal) throw new ImportStopped(plan.refusal);
                const { entity, project, prefixFrom, privateLike } = plan;
                if (project) {
                    if (project.deletedAt) await setImportedProjectDeletedInTx(db, ctx, project.id, false, row.id);
                    // One an undo left is this import's from now on, so its own undo asks after it again.
                    if (entity!.undoneAt) await ImportedEntityRepository.madeAnew(db, ctx, entity!.id, row.id, { recordId: project.id, contentHash: PROJECT_HASH });
                    else await ImportedEntityRepository.touched(db, ctx, entity!.id, row.id, {});
                    projectId = project.id;
                } else {
                    const { teamId, name, keyPrefix } = mapping.target;
                    const created = await createImportedProjectInTx(db, ctx, { teamId, name, keyPrefix, prefixFrom, privateLike }, row.id);
                    if (entity) await ImportedEntityRepository.madeAnew(db, ctx, entity.id, row.id, { recordId: created.id, contentHash: PROJECT_HASH });
                    else await ImportedEntityRepository.createMany(db, ctx, sourceOf(row), row.id, [{ entityKind: 'PROJECT', sourceEntityId: projectEntityIdOf(row), recordId: created.id, contentHash: PROJECT_HASH }]);
                    projectId = created.id;
                    made = { madeProject: true, ...(prefixFrom ? { numbersFrom: prefixFrom } : {}) };
                }
                addCount(counts, 'PROJECT', projectOutcome(plan));
            }
            // A tracker's cycles and milestones, before any item names them.
            if (row.sourceKind !== 'CSV') await issueProjectExtrasInTx(db, ctx, row, projectId, counts);
            const prior = parseOutcome(locked.outcomeCountsJson) ?? { counts: {}, refused: {}, peopleGone: 0 };
            // The base every created row's sort key is planned from.
            const sortBase = await WorkItemRepository.lastSortKey(db, ctx, projectId);
            await WorkImportRepository.claim(db, ctx, row.id, ['IMPORTING'], {
                cursorJson: { phase: 'items', ordinal: 0, projectId, sortBase, ...made } satisfies ImportCursor as object,
                outcomeCountsJson: { ...prior, counts: normaliseCounts(mergeCounts(parseCounts(prior.counts), counts)) },
                progressedAt: new Date(),
            });
            return projectId;
        },
        CHUNK_TX,
    );
    if (outcome === null) return { outcome: 'skipped', rows: 0 };
    await enqueueImportChunk(ctx.tenantId, row.id, 0);
    return { outcome: 'next', rows: 0 };
}

/** A project's record holds no content to compare. */
const PROJECT_HASH = sha256('project');

function csvItemAdapter(mapping: CsvMapping, cat: Catalogue): ItemAdapter {
    return {
        label: 'CSV',
        identity: (payload) => csvRowIdentity((payload as CsvStagedPayload).cells, mapping),
        plan: (payload, rowId) => planCsvRow((payload as CsvStagedPayload).cells, cat.headerCount, mapping, cat.pctx, rowId),
    };
}

/**
 * One chunk of items (decision 735): at most 100 or 30 seconds, one
 * transaction, in the project's queue. A chunk is one kind: a tracker's
 * items, then its relations, then its attachments.
 */
async function itemsChunk(ctx: RequestContext, row: WorkImportRow, mapping: TargetMapping, cursor: ImportCursor): Promise<Omit<ImportJobResult, 'importId'>> {
    const projectId = cursor.projectId!;
    const page = await runInPmContext(ctx, (db) => ImportStagedRepository.page(db, ctx, row.id, cursor.ordinal, IMPORT_LIMITS.chunkItems));
    if (page.length === 0) return completeImport(ctx, row);
    const kind = page[0]!.entityKind;
    const end = page.findIndex((r) => r.entityKind !== kind);
    const rows: ChunkRow[] = (end < 0 ? page : page.slice(0, end)).map((r) => ({ ordinal: r.ordinal, code: r.outcomeCode, payload: JSON.parse(r.payloadEncrypted) as unknown, sourceEntityId: r.sourceEntityId, parentSourceEntityId: r.parentSourceEntityId }));
    if (kind === 'RELATION') return issueRelationsChunk(ctx, row, cursor, rows);
    if (kind === 'ATTACHMENT') return issueAttachmentsChunk(ctx, row, cursor, rows, issueSourceOf(row));
    const decisions = await runInPmContext(ctx, (db) => peopleDecisions(db, ctx, row.id));
    const cat = await runInPmContext(ctx, (db) => loadCatalogue(db, ctx, row, mapping, decisions));
    const adapter = 'kind' in mapping ? issueItemAdapter(mapping, cat, issueSourceOf(row)) : csvItemAdapter(mapping, cat);
    const namedPeople = mapping.defaults.assigneeId ? [...decisions.matched, mapping.defaults.assigneeId] : decisions.matched;
    const project = await runInPmContext(ctx, (db) => ProjectRepository.getAny(db, ctx, projectId));
    if (!project) throw notFound('Project not found', { reason: 'PROJECT_NOT_FOUND' });
    const systemUserId = await ensureTenantSystemUser(ctx.tenantId);
    const started = Date.now();

    const write = () =>
        runInPmContext(
            ctx,
            async (db) => {
                const locked = await lockChain(db, ctx, row.id, 'items', cursor.ordinal);
                if (!locked) return null;
                // The graph lock FIRST when a row names a parent, then the sequence row (each create), then items.
                if (rows.some((r) => !r.code || !REFUSAL_CODES.has(r.code))) await lockWorkItemGraph(db, ctx.tenantId);
                await markTransactionImport(db, row.id);
                const placement = cursor.sortBase === undefined ? null : { base: cursor.sortBase, count: Math.max(row.stagedCount, rows[rows.length - 1]!.ordinal + 1) };
                const out = await writeRows(db, ctx, row, adapter, cat, namedPeople, { id: project.id, keyPrefix: project.keyPrefix }, rows, systemUserId, started, placement);
                const prior = parseOutcome(locked.outcomeCountsJson) ?? { counts: {}, refused: {}, peopleGone: 0 };
                const refused = { ...prior.refused };
                for (const [code, n] of Object.entries(out.refused)) refused[code] = (refused[code] ?? 0) + n;
                const next = out.lastOrdinal + 1;
                await WorkImportRepository.claim(db, ctx, row.id, ['IMPORTING'], {
                    cursorJson: { ...cursor, phase: 'items', ordinal: next } satisfies ImportCursor as object,
                    outcomeCountsJson: {
                        counts: normaliseCounts(mergeCounts(parseCounts(prior.counts), out.counts)),
                        refused,
                        peopleGone: prior.peopleGone + out.peopleGone,
                        ...(row.sourceKind !== 'CSV' ? { changes: (prior.changes ?? 0) + out.changes } : {}),
                    },
                    progressedAt: new Date(),
                });
                return { next, written: out.written };
            },
            CHUNK_TX,
        );
    const done = await inWorkItemGraphQueue(ctx.tenantId, () => inProjectSequenceQueue(ctx.tenantId, projectId, write));
    if (!done) return { outcome: 'skipped', rows: 0 };
    await enqueueImportChunk(ctx.tenantId, row.id, done.next);
    return { outcome: 'next', rows: done.written };
}

/** The labels of the team, found or created (decision 731: an existing label of that name is reused). */
async function labelIdsFor(
    db: PrismaTx,
    ctx: RequestContext,
    row: WorkImportRow,
    teamId: string,
    names: readonly string[],
    known: Map<string, string>,
    counts: ImportCounts,
): Promise<string[]> {
    const out: string[] = [];
    // A row may write one label two ways ("Urgent, urgent"): it is one label, named as first written.
    const byFolded = new Map([...names].reverse().map((name) => [foldValue(name), name]));
    const entityIdOf = (folded: string) => `label:${folded}`.slice(0, 512);
    const records = await ImportedEntityRepository.findMany(db, ctx, sourceOf(row), 'LABEL', [...byFolded.keys()].map(entityIdOf));
    const recordOf = new Map(records.map((e) => [e.sourceEntityId, e]));
    for (const [folded, name] of byFolded) {
        let id = known.get(folded);
        const sourceEntityId = entityIdOf(folded);
        const entity = recordOf.get(sourceEntityId);
        if (!id) {
            const clean = sanitizePlainText(name).trim().slice(0, 50);
            // guardrail-allow: n+1 — a new label once per name per import.
            const sortKey = keyBetween(await LabelRepository.lastSortKey(db, ctx), null);
            // guardrail-allow: n+1 — as above.
            const label = await LabelRepository.create(db, ctx, { teamId, name: clean, sortKey });
            // guardrail-allow: n+1 — as above.
            await logEvent(db, ctx, {
                action: 'LABEL_CREATED',
                entityType: 'Label',
                entityId: label.id,
                details: `Created label ${clean} from an import`,
                detailsJson: { category: 'entity_lifecycle', entityName: 'Label', operation: 'created', via: 'import' },
                metadata: { teamId, importId: row.id },
            });
            id = label.id;
            known.set(folded, id);
            addCount(counts, 'LABEL', 'CREATED');
            if (entity) await ImportedEntityRepository.touched(db, ctx, entity.id, row.id, { recordId: id });
            else await ImportedEntityRepository.createMany(db, ctx, sourceOf(row), row.id, [{ entityKind: 'LABEL', sourceEntityId, recordId: id, contentHash: sha256(folded) }]);
        } else if (!entity || entity.lastImportId !== row.id) {
            // An existing label, counted once in this import.
            addCount(counts, 'LABEL', 'UNCHANGED');
            if (entity) await ImportedEntityRepository.touched(db, ctx, entity.id, row.id, {});
            else await ImportedEntityRepository.createMany(db, ctx, sourceOf(row), row.id, [{ entityKind: 'LABEL', sourceEntityId, recordId: id, contentHash: sha256(folded) }]);
        }
        out.push(id);
    }
    return out;
}

/** An imported comment's marker (decisions 729 and 774): "Imported from CSV · <author as written> · <date>". */
function importedCommentHead(label: string, c: { authorName: string | null; at: Date | null }): string {
    return [`Imported from ${label}`, c.authorName ? sanitizePlainText(c.authorName).slice(0, 200) : null, c.at ? c.at.toISOString().slice(0, 10) : null].filter(Boolean).join(' · ');
}

/** The comment a source's becomes (decision 729): the marker, then its document or its text, which names nobody. */
function importedCommentText(label: string, c: PlannedComment): ReturnType<typeof itemTextFromInput> {
    if (c.doc) {
        const head = { type: 'paragraph', content: [{ type: 'text', text: importedCommentHead(label, c), marks: [{ type: 'italic' }] }] };
        return itemTextFromInput({ type: 'doc', content: [head, ...(c.doc.content ?? [])] }, { field: 'comment', mentions: NO_MENTIONS });
    }
    return itemTextFromInput(`${importedCommentHead(label, c)}\n${cutImportedText(c.text)}`, { field: 'comment', mentions: NO_MENTIONS });
}

/** What a source recorded before the import, as the item keeps it: names and values, each cleaned as stored text is. */
function importedChangeRows(importId: string, workItemId: string, changes: PlannedItem['changes']): ImportedChangeInsert[] {
    const text = (value: string | null, max: number) => (value === null ? null : sanitizePlainText(value).slice(0, max));
    return (changes ?? []).map((c, ordinal) => ({
        workItemId,
        workImportId: importId,
        occurredAt: c.at,
        ordinal,
        changeEncrypted: JSON.stringify({ who: text(c.who, 200), whoUserId: c.whoUserId, field: text(c.field, 200), from: text(c.from, 1_000), to: text(c.to, 1_000) }),
    }));
}

async function writeRows(
    db: PrismaTx,
    ctx: RequestContext,
    row: WorkImportRow,
    adapter: ItemAdapter,
    cat: Catalogue,
    namedPeople: readonly string[],
    project: { id: string; keyPrefix: string },
    rows: readonly ChunkRow[],
    systemUserId: string,
    started: number,
    placement: { base: string | null; count: number } | null,
): Promise<{ counts: ImportCounts; refused: Record<string, number>; peopleGone: number; lastOrdinal: number; written: number; changes: number }> {
    const source = sourceOf(row);
    const counts: ImportCounts = {};
    const refused: Record<string, number> = {};
    let peopleGone = 0;
    let written = 0;
    const changeRows: ImportedChangeInsert[] = [];
    let lastOrdinal = rows[0]!.ordinal - 1;

    const v = await visibleProjects(ctx, db);
    const entities = new Map((await ImportedEntityRepository.findMany(db, ctx, source, 'WORK_ITEM', rows.map((r) => r.sourceEntityId))).map((e) => [e.sourceEntityId, e]));
    const states = new Map((await WorkItemRepository.importStates(db, ctx, v, [...entities.values()].map((e) => e.recordId))).map((s) => [s.id, s]));
    const labelsKnown = new Map((await LabelRepository.list(db, ctx, { teamId: cat.teamId })).map((l) => [foldValue(l.name), l.id]));
    // Parents named in this chunk and the ones this import wrote before it.
    const inChunk = new Map<string, string>();
    const parentNamesOf = (r: ChunkRow): string[] => {
        const ref = adapter.identity(r.payload).parentRef;
        if (r.parentSourceEntityId) return [r.parentSourceEntityId];
        return ref ? parentNames(ref) : [];
    };
    const parentLookups = rows.flatMap(parentNamesOf);
    const earlier = await ImportedEntityRepository.itemsOfImportByName(db, ctx, source, row.id, {
        sourceEntityIds: parentLookups,
        sourceKeys: parentLookups.filter((n) => n.startsWith('key:')).map((n) => n.slice(4)),
    });
    const parentByName = new Map<string, string>();
    // One in another project (somebody moved it, or it was left there by an undo) is no parent of an item made here.
    const parentStates = await WorkItemRepository.importStates(db, ctx, v, earlier.map((e) => e.recordId));
    const parentsHere = new Set(parentStates.filter((s) => s.projectId === project.id).map((s) => s.id));
    for (const e of earlier) {
        if (!parentsHere.has(e.recordId)) continue;
        if (!parentByName.has(e.sourceEntityId)) parentByName.set(e.sourceEntityId, e.recordId);
        if (e.sourceKey && !parentByName.has(`key:${e.sourceKey}`)) parentByName.set(`key:${e.sourceKey}`, e.recordId);
    }
    const commentEntities = new Map<string, ImportedEntityRow>();
    const outcomes: Array<{ ordinal: number; outcome: ImportEntityOutcome; code: string | null }> = [];
    const newEntities: Array<{ entityKind: ImportEntityKind; sourceEntityId: string; sourceKey?: string | null; recordId: string; importedVersion?: number | null; contentHash: string }> = [];

    // The comments this source already wrote, for the rows' comments.
    const allComments: string[] = [];
    const plans = rows.map((r) => {
        if (r.code && REFUSAL_CODES.has(r.code)) return null;
        const plan = adapter.plan(r.payload, r.sourceEntityId);
        if (plan.ok) for (const c of plan.item.comments) allComments.push(c.sourceEntityId);
        return plan;
    });
    for (const e of await ImportedEntityRepository.findMany(db, ctx, source, 'COMMENT', allComments)) commentEntities.set(e.sourceEntityId, e);
    // The cycles and milestones the project phase of a tracker's import made, by their ids in the source.
    const made = async (kind: 'CYCLE' | 'MILESTONE', named: ReadonlyArray<string | null>) =>
        new Map((await ImportedEntityRepository.findMany(db, ctx, source, kind, named.flatMap((id) => id ?? []))).map((e) => [e.sourceEntityId, e.recordId]));
    const planned = plans.flatMap((p) => (p?.ok ? [p.item] : []));
    const cycleIds = await made('CYCLE', planned.map(cycleEntityOf));
    const milestoneIds = await made('MILESTONE', planned.map(milestoneEntityOf));
    const fates = rows.map((r, i) => {
        const plan = plans[i];
        if (!plan?.ok) return null;
        const entity = entities.get(r.sourceEntityId);
        const state = entity ? states.get(entity.recordId) : undefined;
        return { entity, state, outcome: itemOutcome(entity, state, plan.item, cat), copy: copyOf(entity, state, cat), comments: plan.item.comments };
    });
    // One lock order (#6908): the number sequence, the items the chunk writes or writes under, and only then the
    // people it names. A member's removal holds the items that name them before it asks for their membership.
    const parentsNamed = new Set(rows.flatMap((r, i) => (fates[i]?.outcome === 'CREATED' ? parentNamesOf(r) : [])));
    const changed: string[] = [];
    const under = [...parentByName].flatMap(([name, id]) => (parentsNamed.has(name) ? id : []));
    fates.forEach((fate, i) => {
        if (fate?.outcome === 'CREATED' && fate.copy) changed.push(fate.copy.id);
        if (!fate?.state || fate.outcome === 'CREATED' || fate.outcome === 'SKIPPED') return;
        const names = [rows[i]!.sourceEntityId, ...adapter.identity(rows[i]!.payload).names];
        if (fate.outcome === 'UPDATED') changed.push(fate.state.id);
        else if (names.some((name) => parentsNamed.has(name)) || fate.comments.some((c) => !commentEntities.has(c.sourceEntityId))) under.push(fate.state.id);
    });
    if (fates.some((f) => f?.outcome === 'CREATED')) await ProjectRepository.lockSequences(db, ctx, [project.id]);
    // One statement, so one order among them; where none is changed, those it writes under stay free to be edited.
    if (changed.length > 0) await WorkItemRepository.lockForWrite(db, ctx, [...changed, ...under]);
    else await WorkItemRepository.lockForKeyShare(db, ctx, under);
    // The people the import may name, locked FOR KEY SHARE: one gone since the mapping is written as nobody.
    const activePeople = await PmMemberRepository.lockActiveUserIds(db, ctx, project.id, [...new Set(namedPeople)]);
    for (let i = 0; i < rows.length; i++) {
        const r = rows[i]!;
        if (i > 0 && Date.now() - started > IMPORT_LIMITS.chunkMillis) break;
        lastOrdinal = r.ordinal;
        const plan = plans[i];
        if (!plan || !plan.ok) {
            const code = plan && !plan.ok ? plan.code : (r.code ?? 'VALUE_INVALID');
            outcomes.push({ ordinal: r.ordinal, outcome: 'REFUSED', code });
            refused[code] = (refused[code] ?? 0) + 1;
            addCount(counts, 'WORK_ITEM', 'REFUSED');
            continue;
        }
        const item = plan.item;
        const ident = adapter.identity(r.payload);
        const descriptionInput = item.descriptionDoc ?? (item.description === null ? null : cutImportedText(item.description));
        const { entity, state, outcome, copy } = fates[i]!;
        let itemId: string | null = null;
        let number = state?.number ?? 0;
        switch (outcome) {
            case 'SKIPPED':
                outcomes.push({ ordinal: r.ordinal, outcome, code: 'ITEM_DELETED' });
                addCount(counts, 'WORK_ITEM', 'SKIPPED');
                addCount(counts, 'COMMENT', 'SKIPPED', item.comments.length);
                if (entity) await ImportedEntityRepository.touched(db, ctx, entity.id, row.id, {});
                continue;
            case 'UNCHANGED':
            case 'KEPT_EDITED':
                itemId = entity!.recordId;
                // guardrail-allow: n+1 — one record per row, at most a chunk's 100.
                await ImportedEntityRepository.touched(db, ctx, entity!.id, row.id, {});
                break;
            case 'UPDATED': {
                itemId = entity!.recordId;
                // guardrail-allow: n+1 — one versioned write per updated row, at most a chunk's 100 (the edit's own path, decision 732).
                await updateImportedWorkItemInTx(
                    db,
                    ctx,
                    itemId,
                    { title: item.title, description: descriptionInput, priority: item.priority, startDate: item.startDate, dueDate: item.dueDate },
                    state!.version,
                    { via: 'import', importId: row.id },
                );
                // guardrail-allow: n+1 — as above.
                await ImportedEntityRepository.touched(db, ctx, entity!.id, row.id, { importedVersion: state!.version + 1, contentHash: item.contentHash });
                break;
            }
            case 'CREATED': {
                // guardrail-allow: n+1 — a row's labels, found or created once per import.
                const labelIds = await labelIdsFor(db, ctx, row, cat.teamId, item.labels, labelsKnown, counts);
                let parentId: string | null = null;
                if (!(r.code && PARENT_DROPPED.has(r.code))) {
                    for (const name of parentNamesOf(r)) {
                        parentId = inChunk.get(name) ?? parentByName.get(name) ?? null;
                        if (parentId) break;
                    }
                }
                let assigneeId = item.assigneeId;
                if (assigneeId && !activePeople.has(assigneeId)) {
                    assigneeId = null;
                    peopleGone++;
                }
                const keep = cat.keepPrefix !== null && cat.keepPrefix === project.keyPrefix && ident.keyPrefix === project.keyPrefix && ident.keyNumber !== null;
                // guardrail-allow: n+1 — one number given back per item an undo took from this project, at most a chunk's 100.
                const givenBack = copy ? await giveNumberBackInTx(db, ctx, copy) : undefined;
                // guardrail-allow: n+1 — one create per row through the create path (decision 735), at most a chunk's 100.
                const created = await createWorkItemInTx(
                    db,
                    ctx,
                    {
                        projectId: project.id,
                        typeId: item.typeId,
                        title: item.title,
                        description: descriptionInput,
                        stateId: item.stateId,
                        priority: item.priority,
                        assigneeId,
                        parentId,
                        labelIds,
                        startDate: item.startDate,
                        dueDate: item.dueDate,
                        ...(item.estimate !== null ? (cat.pctx.estimateUnit === 'POINTS' ? { estimatePoints: item.estimate } : { estimateMinutes: item.estimate }) : {}),
                        ...(Object.keys(item.customFields).length > 0 ? { customFields: item.customFields } : {}),
                        ...madeRef('cycleId', cycleEntityOf(item), cycleIds),
                        ...madeRef('milestoneId', milestoneEntityOf(item), milestoneIds),
                    },
                    {
                        projected: 'all',
                        import: {
                            importId: row.id,
                            ...(placement ? { sortKey: keyAt(placement.base, null, placement.count, r.ordinal) } : {}),
                            ...(givenBack !== undefined ? { number: givenBack } : keep ? { keptNumber: ident.keyNumber! } : {}),
                            ...(item.createdAt ? { createdAt: item.createdAt } : {}),
                            ...(item.completedAt ? { completedAt: item.completedAt, startedAt: item.startedAt ?? item.createdAt ?? item.completedAt } : item.startedAt ? { startedAt: item.startedAt } : {}),
                        },
                    },
                );
                itemId = created.id;
                number = created.number;
                const record = { sourceKey: ident.sourceKey, recordId: created.id, importedVersion: created.version, contentHash: item.contentHash };
                // guardrail-allow: n+1 — the record of an item made anew after an undo, at most a chunk's 100.
                if (entity) await ImportedEntityRepository.madeAnew(db, ctx, entity.id, row.id, record);
                else newEntities.push({ entityKind: 'WORK_ITEM', sourceEntityId: r.sourceEntityId, ...record });
                written++;
                // The source's recorded changes are data on the item (decision 730), never its transitions.
                changeRows.push(...importedChangeRows(row.id, created.id, item.changes));
                break;
            }
            default:
                break;
        }
        // Every outcome above has its item; no other outcome of an item is planned.
        if (!itemId) continue;
        // A sub-item later in this chunk names this row as its parent.
        if (outcome === 'CREATED' || state?.projectId === project.id) for (const name of [r.sourceEntityId, ...ident.names]) inChunk.set(name, itemId);
        outcomes.push({ ordinal: r.ordinal, outcome, code: r.code && PARENT_DROPPED.has(r.code) ? r.code : null });
        addCount(counts, 'WORK_ITEM', outcome);
        // The row's comments (decision 729): each once, by its record.
        for (const c of item.comments) {
            const kept = commentEntities.get(c.sourceEntityId);
            if (kept && outcome !== 'CREATED') {
                addCount(counts, 'COMMENT', 'UNCHANGED');
                // guardrail-allow: n+1 — one record per comment of the chunk's rows.
                await ImportedEntityRepository.touched(db, ctx, kept.id, row.id, {});
                continue;
            }
            const text = importedCommentText(adapter.label, c)!;
            const author = c.authorUserId && activePeople.has(c.authorUserId) ? c.authorUserId : systemUserId;
            if (c.authorUserId && author === systemUserId) peopleGone++;
            // guardrail-allow: n+1 — one comment per source comment through the comment path's core (decision 735).
            const comment = await addImportedCommentInTx(db, ctx, { id: itemId, number, project: { keyPrefix: project.keyPrefix } }, text, {
                importId: row.id,
                authorUserId: author,
                ...(c.at ? { createdAt: c.at } : {}),
            });
            const record = { recordId: comment.id, importedVersion: null, contentHash: sha256(c.text) };
            // guardrail-allow: n+1 — the record of a comment made again with its item, as above.
            if (kept) await ImportedEntityRepository.madeAnew(db, ctx, kept.id, row.id, record);
            else newEntities.push({ entityKind: 'COMMENT', sourceEntityId: c.sourceEntityId, ...record });
            addCount(counts, 'COMMENT', 'CREATED');
        }
    }
    // Every record in this transaction: the unique key refuses a second.
    await ImportedEntityRepository.createMany(db, ctx, source, row.id, newEntities);
    await ImportedChangeRepository.createMany(db, ctx, changeRows);
    await ImportStagedRepository.setOutcomes(db, ctx, row.id, outcomes);
    return { counts, refused, peopleGone, lastOrdinal, written, changes: changeRows.length };
}

const cycleEntityOf = (item: PlannedItem) => (item.cycleRef ? `sprint:${item.cycleRef}` : null);
const milestoneEntityOf = (item: PlannedItem) => (item.milestoneRef ? `version:${item.milestoneRef}` : null);

/** The cycle or milestone a planned item goes into. One the dry run planned and the project phase did not make stops the import (decision 767). */
function madeRef<K extends 'cycleId' | 'milestoneId'>(key: K, named: string | null, made: ReadonlyMap<string, string>): { [P in K]?: string } {
    if (!named) return {};
    const id = made.get(named);
    if (!id) throw new ImportStopped(key === 'cycleId' ? 'CYCLE_MISSING' : 'MILESTONE_MISSING');
    return { [key]: id } as { [P in K]?: string };
}

/** The last chunk found nothing left: COMPLETED, audited, and the bells after the commit (decision 734). */
async function completeImport(ctx: RequestContext, row: WorkImportRow): Promise<Omit<ImportJobResult, 'importId'>> {
    const ended = await runInPmContext(ctx, async (db) => {
        const locked = await WorkImportRepository.lock(db, ctx, row.id);
        if (!locked || locked.status !== 'IMPORTING') return null;
        const cursor = parseCursor(locked);
        const ok = await WorkImportRepository.claim(
            db,
            ctx,
            row.id,
            ['IMPORTING'],
            { status: 'COMPLETED', completedAt: new Date(), progressedAt: new Date(), cursorJson: { ...(cursor ?? { ordinal: 0 }), phase: 'done' } as object },
            { bump: true },
        );
        if (!ok) return null;
        // Numbers people were given in the project the prefix came back from name nothing else here.
        if (cursor?.projectId && cursor.numbersFrom) await ProjectRepository.raiseNumbersTo(db, ctx, cursor.projectId, cursor.numbersFrom);
        const outcome = parseOutcome(locked.outcomeCountsJson);
        // The project held nothing when the import began: its items may be the workspace's first (8.2).
        if (cursor?.projectId && cursor.sortBase === null && countOf(outcome?.counts, 'WORK_ITEM', 'CREATED') > 0) {
            noteFirstItemOf(db, ctx, cursor.projectId, 'import');
        }
        await logEvent(db, ctx, {
            action: 'WORK_IMPORT_COMPLETED',
            entityType: 'WorkImport',
            entityId: row.id,
            details: 'An import finished',
            detailsJson: { category: 'status_change', entityName: 'WorkImport', fromStatus: 'IMPORTING', toStatus: 'COMPLETED' },
            metadata: { counts: outcome?.counts ?? {} },
        });
        return locked;
    });
    if (!ended) return { outcome: 'skipped', rows: 0 };
    const outcome = parseOutcome(ended.outcomeCountsJson);
    await ringImportEnded(ctx, {
        importId: row.id,
        userIds: [ended.startedByUserId, ended.actingUserId],
        outcome: {
            kind: 'COMPLETED',
            created: countOf(outcome?.counts, 'WORK_ITEM', 'CREATED'),
            updated: countOf(outcome?.counts, 'WORK_ITEM', 'UPDATED'),
            refused: countOf(outcome?.counts, 'WORK_ITEM', 'REFUSED'),
        },
    });
    return { outcome: 'done', rows: 0 };
}

// ─── Undo ──────────────────────────────────────────────────────────────────

/**
 * "Undo import" (decision 733): the items this import created, soft-deleted
 * under its one deletion group, 100 at a time, except those someone changed
 * since (their version moved), worked on without changing them (a comment, time,
 * a link: {@link WorkItemRepository.workedOn}) or gave a sub-item of their own,
 * and every parent of one kept, all listed as kept. A project the import created
 * is deleted when nobody left anything in it; its prefix stays spent, except for
 * a new import of the same source ({@link planProject}), which makes what this
 * deleted anew. Re-runs from the start after an interruption: what is deleted
 * stays deleted.
 */
export async function processImportUndo(payload: { tenantId: string; importId: string }): Promise<ImportJobResult> {
    // Closed: the chain stops here; the watchdog restarts it once imports open again.
    if (!isPmImportsOpen()) return { importId: payload.importId, outcome: 'skipped', rows: 0 };
    const row = await readImportAsSystem(payload.tenantId, payload.importId);
    if (!row || row.status !== 'UNDOING' || !row.deletionId) return { importId: payload.importId, outcome: 'skipped', rows: 0 };
    const ctx = await resolveMemberContext({ tenantId: payload.tenantId, userId: row.actingUserId, job: 'pm-import-undo', discriminator: row.id });
    if (!ctx || !mayDeleteImported(ctx)) {
        await failImport(payload.tenantId, row.id, ctx ? 'IMPORTER_REFUSED' : 'IMPORTER_GONE');
        return { importId: row.id, outcome: 'failed', rows: 0 };
    }
    try {
        return { importId: row.id, outcome: 'done', rows: await undo(ctx, row, row.deletionId) };
    } catch (err) {
        logger.warn('import undo failed', { component: 'pm-imports', importId: row.id, code: codeOf(err), error: err instanceof Error ? err.name : 'unknown' });
        await failImport(payload.tenantId, row.id, codeOf(err));
        return { importId: row.id, outcome: 'failed', rows: 0 };
    }
}

async function undo(ctx: RequestContext, row: WorkImportRow, deletionId: string): Promise<number> {
    // Read every item the import created, with its state now.
    const items: Array<{ entityId: string; id: string; parentId: string | null; projectId: string; changed: boolean; deleted: boolean; undone: boolean }> = [];
    let after: string | null = null;
    for (;;) {
        const cursorId: string | null = after;
        // guardrail-allow: n+1 — the undo's walk, 100 records a page.
        const page = await runInPmContext(ctx, async (db) => {
            const entities = await ImportedEntityRepository.firstWrittenBy(db, ctx, row.id, 'WORK_ITEM', cursorId, PLAN_PAGE);
            const ids = entities.map((e) => e.recordId);
            const states = new Map((await WorkItemRepository.importStates(db, ctx, await visibleProjects(ctx, db), ids)).map((s) => [s.id, s]));
            const workedOn = new Set([...(await WorkItemRepository.workedOn(db, ctx, ids)), ...(await TimeEntryRepository.itemsWithTime(db, ctx, ids))]);
            return entities.map((e) => ({ e, s: states.get(e.recordId), worked: workedOn.has(e.recordId) }));
        });
        for (const { e, s, worked } of page) {
            if (!s) continue;
            const deletedByThis = s.deletedAt !== null && s.deletionId === deletionId;
            items.push({ entityId: e.id, id: s.id, parentId: s.parentId, projectId: s.projectId, changed: s.deletedAt === null && (worked || s.version !== e.importedVersion), deleted: s.deletedAt !== null, undone: deletedByThis });
        }
        if (page.length < PLAN_PAGE) break;
        after = page[page.length - 1]!.e.id;
    }
    const mine = new Map(items.map((i) => [i.id, i]));
    // A live sub-item someone else made keeps its parent (and every parent above it).
    const keep = new Set(items.filter((i) => i.changed).map((i) => i.id));
    const liveIds = items.filter((i) => !i.deleted).map((i) => i.id);
    for (let i = 0; i < liveIds.length; i += PLAN_PAGE) {
        const slice = liveIds.slice(i, i + PLAN_PAGE);
        // guardrail-allow: n+1 — the live children of 100 items a read.
        const children = await runInPmContext(ctx, async (db) => WorkItemRepository.liveChildrenOf(db, ctx, await visibleProjects(ctx, db), slice));
        for (const c of children) if (!mine.has(c.id) && c.parentId) keep.add(c.parentId);
    }
    const frontier = [...keep];
    while (frontier.length > 0) {
        const id = frontier.pop()!;
        const parent = mine.get(id)?.parentId;
        if (parent && mine.has(parent) && !keep.has(parent)) {
            keep.add(parent);
            frontier.push(parent);
        }
    }
    const toDelete = items.filter((i) => !i.deleted && !keep.has(i.id));
    let deleted = 0;
    for (let i = 0; i < toDelete.length; i += PLAN_PAGE) {
        const slice = toDelete.slice(i, i + PLAN_PAGE);
        // guardrail-allow: n+1 — one transaction per 100 deletions.
        deleted += await runInPmContext(ctx, async (db) => {
            const locked = await WorkImportRepository.lock(db, ctx, row.id);
            if (!locked || locked.status !== 'UNDOING') return 0;
            const n = await softDeleteImportedItemsInTx(db, ctx, slice.map((s) => s.id), deletionId);
            await ImportedEntityRepository.markUndone(db, ctx, slice.map((s) => s.entityId), new Date());
            await WorkImportRepository.claim(db, ctx, row.id, ['UNDOING'], { progressedAt: new Date() });
            return n;
        }, CHUNK_TX);
    }
    const kept = items.filter((i) => !i.deleted && keep.has(i.id)).length;
    // What an interrupted undo had deleted; an item somebody deleted themselves is neither deleted by this nor kept.
    const alreadyDeleted = items.filter((i) => i.undone).length;
    return runInPmContext(ctx, async (db) => {
        const locked = await WorkImportRepository.lock(db, ctx, row.id);
        if (!locked || locked.status !== 'UNDOING') return deleted;
        // The project this import created, when nobody left anything in it.
        let projectDeleted = false;
        const [projectEntity] = await ImportedEntityRepository.findMany(db, ctx, sourceOf(row), 'PROJECT', [projectEntityIdOf(row)]);
        if (projectEntity && projectEntity.firstImportId === row.id) {
            const inUse = kept > 0 || (await WorkItemRepository.anythingLeftInProject(db, ctx, projectEntity.recordId)) || (await TimeEntryRepository.anyInProject(db, ctx, projectEntity.recordId));
            if (!inUse) {
                projectDeleted = await setImportedProjectDeletedInTx(db, ctx, projectEntity.recordId, true, row.id);
            }
            // Left for somebody's work or not, a later import may make the source's project anew beside it.
            await ImportedEntityRepository.markUndone(db, ctx, [projectEntity.id], new Date());
        }
        const cursor = parseCursor(locked) ?? { phase: 'undo' as const, ordinal: 0 };
        await WorkImportRepository.claim(
            db,
            ctx,
            row.id,
            ['UNDOING'],
            { status: 'UNDONE', undoneAt: new Date(), progressedAt: new Date(), cursorJson: { ...cursor, phase: 'undo', undo: { deleted: deleted + alreadyDeleted, kept, projectDeleted } } as object },
            { bump: true },
        );
        await logEvent(db, ctx, {
            action: 'WORK_IMPORT_UNDONE',
            entityType: 'WorkImport',
            entityId: row.id,
            details: 'An import was undone',
            detailsJson: { category: 'status_change', entityName: 'WorkImport', fromStatus: 'UNDOING', toStatus: 'UNDONE' },
            metadata: { deleted: deleted + alreadyDeleted, kept, projectDeleted, deletionId },
        });
        return deleted;
    });
}

// ─── The watchdog and the purge ────────────────────────────────────────────

/**
 * Every 15 minutes: a workspace's import whose chain has not moved for 30
 * minutes gets its next step enqueued again, under the job id the chain uses
 * (never a second chain: BullMQ keeps one job per id, and each chunk checks the
 * cursor under the import's lock).
 */
export async function restartStuckImports(ctx: RequestContext, now: Date = new Date()): Promise<{ restarted: number }> {
    if (!isPmImportsOpen()) return { restarted: 0 };
    const before = new Date(now.getTime() - IMPORT_LIMITS.stuckMinutes * 60_000);
    const rows = await runInPmContext(ctx, (db) => WorkImportRepository.stuck(db, ctx, before));
    let restarted = 0;
    for (const r of rows) {
        const cursor = parseCursor(r);
        const payload = { tenantId: ctx.tenantId, importId: r.id };
        try {
            // guardrail-allow: n+1 — one enqueue per stuck import, of which a workspace has at most one (`WorkImport_one_in_progress`).
            if (r.status === 'CHECKING') await enqueue('pm-import-dry-run', payload, { jobId: importJobId(r.id, 'dry') });
            // guardrail-allow: n+1 — as above.
            else if (r.status === 'UNDOING') await enqueue('pm-import-undo', payload, { jobId: importJobId(r.id, 'undo') });
            // guardrail-allow: n+1 — as above.
            else await enqueueImportChunk(ctx.tenantId, r.id, cursor?.phase === 'items' ? cursor.ordinal : -1);
            restarted++;
        } catch (err) {
            logger.warn('import watchdog enqueue failed', { component: 'pm-imports', importId: r.id, error: err instanceof Error ? err.name : 'unknown' });
        }
    }
    return { restarted };
}

/** Imports a night purges in one workspace; the rest wait for the next night. */
const PURGE_BATCH = 200;

/** The statuses an import left before its start is cancelled from. */
const ABANDONED: ReadonlySet<WorkImportStatus> = new Set(['MAPPING', 'CHECKED', 'FAILED']);

/**
 * Nightly: the staged copy of a workspace's import that completed or was undone
 * more than 30 days ago, or was cancelled, is deleted (decision 731). An import
 * left before its start for 30 days is cancelled and its file deleted. It runs
 * while imports are closed too: retention does not wait for a switch.
 */
export async function purgeStagedImports(ctx: RequestContext, now: Date = new Date()): Promise<{ purged: number; rows: number; abandoned: number }> {
    const before = new Date(now.getTime() - IMPORT_LIMITS.stagedDays * 86_400_000);
    const due = await runInPmContext(ctx, (db) => WorkImportRepository.stagedDue(db, ctx, before, PURGE_BATCH));
    const total = { purged: 0, rows: 0, abandoned: 0 };
    for (const d of due) {
        try {
            // guardrail-allow: n+1 — one import at a time, each in its own transaction, at most PURGE_BATCH a night.
            const result = await runInPmContext(ctx, async (db) => {
                const locked = await WorkImportRepository.lock(db, ctx, d.id);
                if (!locked || locked.stagedPurgedAt) return null;
                const rows = await ImportStagedRepository.deleteFor(db, ctx, d.id);
                const left = locked.importStartedAt === null && ABANDONED.has(locked.status);
                await WorkImportRepository.claim(db, ctx, d.id, [locked.status], { stagedPurgedAt: now, csvFileId: null, ...(left ? { status: 'CANCELLED', failureCode: null } : {}) });
                return { rows, fileId: locked.csvFileId, left };
            });
            if (!result) continue;
            // guardrail-allow: n+1 — as above, the file after its row's commit.
            if (result.fileId) await deleteCsvFile(result.fileId);
            total.purged++;
            total.rows += result.rows;
            if (result.left) total.abandoned++;
        } catch (err) {
            logger.warn('import staged purge failed', { component: 'pm-imports', importId: d.id, error: err instanceof Error ? err.name : 'unknown' });
        }
    }
    return total;
}
