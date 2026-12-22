/**
 * What the import's jobs do for a Jira source (Islestone module A39d;
 * Islestone's `usecases/import/jira-run.ts`, sub-phase 5.5b, same licensor; its
 * owner decisions 726, 730, 731, 735 and 736). The chain, its cursor, its counts
 * and its undo are `import-run.ts`'s, and what both kinds share is
 * `import-chain.ts`'s.
 *
 *   - The dry run first reads the source into the staged copy, a page of at
 *     most 100 issues at a time, each page's changelogs (bulk) and the comments
 *     the search did not carry, committed with its progress in the scope, so a
 *     stop, a limit or a restart resumes from the next page. A 429 ends the job
 *     and enqueues it again after `Retry-After`: the worker never sleeps. A
 *     refused credential stops it `SOURCE_REFUSED` and marks the source.
 *   - It then plans as the CSV dry run does (parents first, the people, the
 *     counts), chooses which sprints become cycles, and stages each link
 *     (`RELATION`) and attachment (`ATTACHMENT`) after the items with its
 *     planned outcome, so the import's counts equal the dry run's.
 *   - The import's project phase makes the cycles and milestones; the item
 *     chunks are the shared ones ({@link jiraItemAdapter} plans an issue); then
 *     the relations under the graph lock, then the attachments, each fetched
 *     before its chunk's transaction and handed to the upload path of the
 *     module's files (A31a): the same reservation, the same caps, the same
 *     malware check. A file the import brings rings nobody (decision 734;
 *     `file-check.ts` asks its record).
 */
import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';

import type { ImportEntityKind, ImportEntityOutcome } from '@prisma/client';

import { CYCLE_MAX_DAYS, dayKey } from '@/app-layer/domain/pm/cycle';
import { logEvent } from '@/app-layer/events/audit';
import { IntegrationAuthError, IntegrationRateLimitedError } from '@/app-layer/integrations/http-resilience';
import { downloadJiraAttachment, jiraSearchFields, readAllJiraComments, readJiraChangelogs, searchJiraIssues, type JiraConnection } from '@/app-layer/integrations/providers/pm-import/jira';
import { ImportDownloadTooLargeError } from '@/app-layer/integrations/providers/pm-import/provider-http';
import { enqueue } from '@/app-layer/jobs/queue';
import { CycleRepository } from '@/app-layer/repositories/pm/CycleRepository';
import { FileRepository, onItem } from '@/app-layer/repositories/pm/FileRepository';
import { ImportedEntityRepository, ImportStagedRepository, WorkImportRepository, type ImportedEntityRow, type WorkImportRow } from '@/app-layer/repositories/pm/ImportRepository';
import { LabelRepository } from '@/app-layer/repositories/pm/LabelRepository';
import { MilestoneRepository } from '@/app-layer/repositories/pm/MilestoneRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { WorkItemRelationRepository } from '@/app-layer/repositories/pm/WorkItemRelationRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { runInPmContext } from '@/lib/pm/db-context';
import { ATTACHMENTS_PER_PARENT } from '@/lib/pm/files/attachments';
import { fileCeilings, isPmFilesOpen, stagedUploadPath, uploadStagingRoot } from '@/lib/pm/files/config';
import { effectiveLimits } from '@/lib/pm/files/limits';
import { configuredFileStore } from '@/lib/pm/files/storage';
import { addCount, countOf, IMPORT_LIMITS, mergeCounts, normaliseCounts, parseCounts, type ImportCounts } from '@/lib/pm/import/counts';
import { foldValue } from '@/lib/pm/import/csv-mapping';
import type { JiraMapping } from '@/lib/pm/import/jira-mapping';
import { importJobId } from '@/lib/pm/import/job-id';

import { createImportedCycleInTx, cycleToday } from './cycle';
import { assertUploadable, makeFileInTx, queueFileCheck, startUploadInTx } from './file-upload';
import {
    CHUNK_TX,
    enqueueImportChunk,
    ImportStopped,
    loadCatalogue,
    lockChain,
    matchPeople,
    peopleDecisions,
    PLAN_PAGE,
    predictPage,
    readAllStaged,
    REFUSAL_CODES,
    sha256,
    sourceOf,
    type Catalogue,
    type ChunkRow,
    type ImportJobResult,
    type ItemAdapter,
} from './import-chain';
import { orderCsvRows, type CsvRowIdentity, type PlannedItem } from './import-csv-plan';
import {
    chooseSprintCycles,
    closesBlocksCycle,
    jiraAttachmentsOf,
    jiraIdentity,
    jiraPeople,
    jiraRelationsOf,
    planJiraIssue,
    stagedIssueOf,
    type JiraStagedAttachment,
    type JiraStagedIssue,
    type JiraStagedRelation,
    type PlannedCycle,
} from './import-jira-plan';
import { jiraConnectionOf, markImportSourceRefused, sourceFailureCode, touchImportSource } from './import-source';
import { createImportedMilestoneInTx, importedMilestoneName } from './milestone';
import { inProjectSequenceQueue } from './project-sequence-queue';
import { parseJiraScope, parseOutcome, type ImportCursor, type JiraScope, type JiraStageProgress } from './work-import';
import { lockWorkItemGraph } from './work-item-graph-lock';
import { inWorkItemGraphQueue } from './work-item-graph-queue';
import { addImportedRelationInTx } from './work-item-relations';

/** Attachments fetched for one chunk, at most: each is streamed to the staging directory before the chunk's transaction. */
const ATTACHMENTS_PER_CHUNK = 10;
/** The bounds of a wait a source asks for, in milliseconds (its `Retry-After`). */
const WAIT = { min: 5_000, unnamed: 60_000, max: 3_600_000 } as const;

type StagedIssue = JiraStagedIssue & { seq: number };
type Outcome = { ordinal: number; outcome: ImportEntityOutcome; code: string | null };
type NewEntity = { entityKind: ImportEntityKind; sourceEntityId: string; recordId: string; contentHash: string };
type ChunkResult = Omit<ImportJobResult, 'importId'>;

/** The code a source's failure stops the import with; null for any other error. */
export function jiraFailureOf(err: unknown): string | null {
    return err instanceof ImportDownloadTooLargeError ? 'FILE_TOO_LARGE' : sourceFailureCode(err);
}

async function connectionOf(ctx: RequestContext, row: WorkImportRow): Promise<JiraConnection> {
    const sourceId = row.importSourceId;
    const conn = sourceId ? await runInPmContext(ctx, (db) => jiraConnectionOf(db, ctx, sourceId)) : null;
    if (!conn) throw new ImportStopped('SOURCE_REMOVED');
    return conn;
}

/** How long to wait after a 429: what the source asked for, at least 5 seconds and at most an hour. */
const waitFor = (err: IntegrationRateLimitedError): number => Math.min(WAIT.max, Math.max(WAIT.min, err.retryAfterMs ?? WAIT.unnamed));

/** The chain is due only after the wait, so the watchdog counts from then. */
async function noteWait(ctx: RequestContext, row: WorkImportRow, wait: number): Promise<void> {
    await runInPmContext(ctx, (db) => WorkImportRepository.claim(db, ctx, row.id, ['CHECKING', 'IMPORTING'], { progressedAt: new Date(Date.now() + wait) }));
}

/** A refused credential marks the source before the import stops `SOURCE_REFUSED`. */
async function onSourceError(ctx: RequestContext, row: WorkImportRow, err: unknown): Promise<void> {
    if (err instanceof IntegrationAuthError && row.importSourceId) await markImportSourceRefused(ctx.tenantId, row.importSourceId);
}

// ─── Reading the source ────────────────────────────────────────────────────

/** A page of issues with their comments and changelogs, as staged. */
async function readPage(conn: JiraConnection, scope: JiraScope, jql: string, pageToken: string | null): Promise<{ staged: JiraStagedIssue[]; next: string | null }> {
    const page = await searchJiraIssues(conn, jql, jiraSearchFields(scope.catalogue.fields), pageToken);
    const changelogs = await readJiraChangelogs(conn, page.issues.map((i) => i.id));
    const staged: JiraStagedIssue[] = [];
    for (const issue of page.issues) {
        const embedded = issue.fields.comment ?? { comments: [], total: 0 };
        const total = embedded.total ?? embedded.comments.length;
        // guardrail-allow: n+1 — only an issue whose comments the search did not carry, read by its own pages.
        const comments = total <= embedded.comments.length ? { comments: embedded.comments, total } : await readAllJiraComments(conn, issue.id);
        staged.push(stagedIssueOf(issue, scope.catalogue.fields, comments, changelogs.get(issue.id) ?? []));
    }
    return { staged, next: page.nextPageToken };
}

const sumOf = (staged: readonly JiraStagedIssue[], count: (issue: JiraStagedIssue) => number) => staged.reduce((n, s) => n + count(s), 0);

/**
 * Read the source into the staged copy, a page at a time, each page committed
 * with its progress. Returns the scope as staged, `'waiting'` after a 429
 * (the dry run is enqueued again), or `null` when the import moved on: it was
 * stopped or cancelled meanwhile, or another job read this page.
 */
async function stageJira(ctx: RequestContext, row: WorkImportRow, scope: JiraScope): Promise<JiraScope | 'waiting' | null> {
    const conn = await connectionOf(ctx, row);
    const jql = scope.jql ?? `project = "${scope.catalogue.project.key}" ORDER BY key ASC`;
    let stage: JiraStageProgress = scope.stage ?? { pageToken: null, done: false, issues: 0, worklogs: 0, votes: 0, commentsBeyond: 0 };
    if (!scope.stage) await runInPmContext(ctx, (db) => ImportStagedRepository.deleteFor(db, ctx, row.id));
    let current = scope;
    while (!stage.done) {
        let page: Awaited<ReturnType<typeof readPage>>;
        try {
            // guardrail-allow: n+1 — the source's pages, one at a time, each committed before the next is asked for.
            page = await readPage(conn, scope, jql, stage.pageToken);
        } catch (err) {
            if (err instanceof IntegrationRateLimitedError) {
                const wait = waitFor(err);
                await noteWait(ctx, row, wait);
                await enqueue('pm-import-dry-run', { tenantId: ctx.tenantId, importId: row.id }, { jobId: importJobId(row.id, `dry-w${Date.now()}`), delay: wait });
                return 'waiting';
            }
            await onSourceError(ctx, row, err);
            throw err;
        }
        const from = stage.issues;
        stage = {
            pageToken: page.next,
            done: page.next === null || page.staged.length === 0,
            issues: from + page.staged.length,
            worklogs: stage.worklogs + sumOf(page.staged, (s) => s.worklogs),
            votes: stage.votes + sumOf(page.staged, (s) => s.votes),
            commentsBeyond: stage.commentsBeyond + sumOf(page.staged, (s) => s.commentsBeyond),
        };
        if (stage.issues > IMPORT_LIMITS.maxItems) throw new ImportStopped('IMPORT_SCOPE_TOO_LARGE');
        current = { ...current, stage };
        const next = { scopeEncrypted: JSON.stringify(current), stagedCount: stage.issues };
        const staged = page.staged.map((s, i) => {
            const text = JSON.stringify({ ...s, seq: from + i } satisfies StagedIssue);
            return { ordinal: from + i, entityKind: 'WORK_ITEM' as const, sourceEntityId: `seq:${from + i}`, payloadEncrypted: text, contentHash: sha256(text) };
        });
        // guardrail-allow: n+1 — one transaction per page of the source.
        const ok = await runInPmContext(ctx, async (db) => {
            const locked = await WorkImportRepository.lock(db, ctx, row.id);
            if (!locked || locked.status !== 'CHECKING' || (parseJiraScope(locked).stage?.issues ?? 0) !== from) return false;
            await ImportStagedRepository.insertMany(db, ctx, row.id, staged);
            return WorkImportRepository.claim(db, ctx, row.id, ['CHECKING'], { ...next, progressedAt: new Date() });
        }, CHUNK_TX);
        if (!ok) return null;
    }
    if (row.importSourceId) await touchImportSource(ctx, row.importSourceId);
    return current;
}

// ─── The dry run ───────────────────────────────────────────────────────────

interface IndexedIssue {
    id: string;
    seq: number;
    ident: CsvRowIdentity;
}

/** A version the written items name, as the milestone it becomes. */
type PlannedMilestone = NonNullable<JiraScope['planned']>['milestones'][number];

/**
 * A Jira dry run (decision 731): read the source (or carry on reading it),
 * then plan every issue, its links and its attachments, and count what the
 * import will do. Writes nothing of the workspace but the staged rows, the
 * people's suggestions and the counts.
 */
export async function jiraDryRun(ctx: RequestContext, row: WorkImportRow, mapping: JiraMapping): Promise<number | 'waiting'> {
    let scope = parseJiraScope(row);
    if (!scope.stage?.done) {
        const staged = await stageJira(ctx, row, scope);
        if (staged === 'waiting') return 'waiting';
        if (staged === null) return 0;
        scope = staged;
    }
    const stage = scope.stage!;
    const total = stage.issues;
    // Every dry run plans the links and attachments again, from the issues.
    await runInPmContext(ctx, (db) => ImportStagedRepository.deleteKinds(db, ctx, row.id, ['RELATION', 'ATTACHMENT']));

    // Pass A: identities, people and sprints, in the source's order.
    const people = new Map<string, { written: string; email: string | null }>();
    const sprints = new Map<string, JiraStagedIssue['sprints'][number]>();
    const index = await readAllStaged<IndexedIssue, StagedIssue>(ctx, row.id, (r) => {
        for (const p of jiraPeople(r.payload)) if (!people.has(p.id)) people.set(p.id, { written: p.written, email: p.email });
        for (const s of r.payload.sprints) if (!sprints.has(s.id)) sprints.set(s.id, s);
        return { id: r.id, seq: r.payload.seq, ident: jiraIdentity(r.payload) };
    });
    index.sort((a, b) => a.seq - b.seq);
    await runInPmContext(ctx, (db) => matchPeople(db, ctx, row, people));
    const order = orderCsvRows(index.map((r) => ({ sourceEntityId: r.ident.sourceEntityId, names: r.ident.names, parentRef: r.ident.parentRef, refused: false, keyNumber: r.ident.keyNumber })));
    const position = new Array<number>(index.length);
    order.order.forEach((i, ordinal) => {
        position[i] = ordinal;
    });
    await runInPmContext(
        ctx,
        async (db) => {
            await ImportStagedRepository.reorder(db, ctx, row.id, index.map((r, i) => ({ id: r.id, ordinal: position[i]!, sourceEntityId: order.duplicate[i] ? `dup:${r.seq}` : r.ident.sourceEntityId })));
            await ImportStagedRepository.clearOutcomes(db, ctx, row.id);
        },
        CHUNK_TX,
    );

    // The sprints that become cycles: those this source made before and the team still has, then new ones that fit.
    const decisions = await runInPmContext(ctx, (db) => peopleDecisions(db, ctx, row.id));
    const cycles = await runInPmContext(ctx, (db) => planCycles(db, ctx, row, mapping, [...sprints.values()]));
    scope = { ...scope, planned: { cycles: cycles.planned, milestones: [] } };
    const planning = { ...row, scopeEncrypted: JSON.stringify(scope) };
    const cat = await runInPmContext(ctx, (db) => loadCatalogue(db, ctx, planning, mapping, decisions));

    // Pass B: each issue's plan, in the write order.
    const counts: ImportCounts = {};
    const refused: Record<string, number> = {};
    const notes: Record<string, number> = {};
    const keys = { kept: 0, renumbered: 0 };
    const bump = (into: Record<string, number>, code: string) => {
        into[code] = (into[code] ?? 0) + 1;
    };
    let blocking = 0;
    let changes = 0;
    let last = cat.lastNumber;
    const labels = new Set<string>();
    const notWritten = new Set<number>();
    const issues: PlannedIssues = { outcomeOf: new Map(), itemOf: new Map() };
    const relations: JiraStagedRelation[] = [];
    const attachments: JiraStagedAttachment[] = [];
    const versions = new Map<string, PlannedMilestone>();
    const ignoredLinks = new Set<string>();
    if (mapping.target.kind === 'new') addCount(counts, 'PROJECT', !cat.projectEntity || !cat.project ? 'CREATED' : cat.projectDeleted ? 'RESTORED' : 'UNCHANGED');
    for (const c of cycles.planned) addCount(counts, 'CYCLE', cycles.kept.has(c.sprintId) ? 'UNCHANGED' : 'CREATED');
    let from = 0;
    while (from < total) {
        // guardrail-allow: n+1 — the plan's walk, 100 staged rows a page, each page's records read in one batch.
        const page = await runInPmContext(ctx, (db) => ImportStagedRepository.page(db, ctx, row.id, from, PLAN_PAGE));
        if (page.length === 0) break;
        const codes: Array<{ ordinal: number; outcome: null; code: string | null }> = [];
        const planned: Array<{ index: number; plan: PlannedItem; issue: JiraStagedIssue; ident: CsvRowIdentity }> = [];
        for (const r of page) {
            const i = order.order[r.ordinal]!;
            const issue = JSON.parse(r.payloadEncrypted) as StagedIssue;
            const linked = jiraRelationsOf(issue, mapping);
            for (const id of linked.ignored) ignoredLinks.add(id);
            relations.push(...linked.relations);
            attachments.push(...jiraAttachmentsOf(issue));
            const plan = order.duplicate[i] ? ({ ok: false, code: 'DUPLICATE_ROW' } as const) : planJiraIssue(issue, mapping, cat.pctx);
            if (!plan.ok) {
                codes.push({ ordinal: r.ordinal, outcome: null, code: plan.code });
                notWritten.add(i);
                if (!order.duplicate[i]) issues.outcomeOf.set(issue.issueId, 'REFUSED');
                bump(refused, plan.code);
                addCount(counts, 'WORK_ITEM', 'REFUSED');
                if (plan.code === 'FIELD_SET_UNMET') blocking++;
                continue;
            }
            const parent = order.parentOf[i] ?? null;
            const note = order.notes[i] ?? (parent !== null && notWritten.has(parent) ? 'PARENT_REFUSED' : null);
            codes.push({ ordinal: r.ordinal, outcome: null, code: note });
            if (note) bump(notes, note);
            planned.push({ index: i, plan: plan.item, issue, ident: index[i]!.ident });
        }
        // What this source already wrote, and those items as they are now.
        const predicted = await runInPmContext(ctx, (db) => predictPage(db, ctx, row, planned.map((x) => ({ sourceEntityId: x.ident.sourceEntityId, plan: x.plan }))));
        planned.forEach((x, k) => {
            const outcome = predicted.items[k]!;
            issues.outcomeOf.set(x.issue.issueId, outcome);
            addCount(counts, 'WORK_ITEM', outcome);
            if (outcome === 'SKIPPED') {
                notWritten.add(x.index);
                addCount(counts, 'COMMENT', 'SKIPPED', x.plan.comments.length);
                return;
            }
            const entity = predicted.entities.get(x.ident.sourceEntityId);
            if (entity) issues.itemOf.set(x.issue.issueId, entity.recordId);
            for (const c of x.plan.comments) addCount(counts, 'COMMENT', predicted.comments.has(c.sourceEntityId) ? 'UNCHANGED' : 'CREATED');
            const version = x.issue.versions.find((v) => v.id === x.plan.milestoneRef);
            if (version && !versions.has(version.id)) versions.set(version.id, { versionId: version.id, name: version.name, releaseDate: version.releaseDate });
            if (outcome !== 'CREATED') return;
            changes += x.plan.changes?.length ?? 0;
            for (const l of x.plan.labels) labels.add(foldValue(l));
            const kept = cat.keepPrefix !== null && x.ident.keyPrefix === cat.keepPrefix && x.ident.keyNumber !== null ? x.ident.keyNumber : null;
            if (kept !== null) keys[kept > last ? 'kept' : 'renumbered']++;
            last = kept !== null && kept > last ? kept : last + 1;
        });
        await runInPmContext(ctx, (db) => ImportStagedRepository.setOutcomes(db, ctx, row.id, codes));
        from = page[page.length - 1]!.ordinal + 1;
    }
    // Labels the created items name: an existing one is reused.
    const live = new Set((await runInPmContext(ctx, (db) => LabelRepository.list(db, ctx, { teamId: cat.teamId }))).map((l) => foldValue(l.name)));
    for (const folded of labels) addCount(counts, 'LABEL', live.has(folded) ? 'UNCHANGED' : 'CREATED');
    const milestones = [...versions.values()].sort((a, b) => (a.versionId < b.versionId ? -1 : 1));
    for (const outcome of await runInPmContext(ctx, (db) => predictMilestones(db, ctx, row, cat, milestones))) addCount(counts, 'MILESTONE', outcome);

    // The links and attachments, staged after the items with their planned outcomes.
    const links = await runInPmContext(ctx, (db) => planRelations(db, ctx, row, relations, issues));
    const files = await runInPmContext(ctx, (db) => planAttachments(db, ctx, row, attachments, issues));
    const extras = [...links, ...files.rows];
    for (const e of extras) {
        if (e.code) bump(refused, e.code);
        addCount(counts, e.kind, e.outcome);
    }
    await runInPmContext(
        ctx,
        (db) =>
            ImportStagedRepository.insertMany(
                db,
                ctx,
                row.id,
                extras.map((e, i) => {
                    const text = JSON.stringify(e.payload);
                    return { ordinal: total + i, entityKind: e.kind, sourceEntityId: e.sourceEntityId, payloadEncrypted: text, contentHash: sha256(text), outcomeCode: e.code };
                }),
            ),
        CHUNK_TX,
    );

    const summary = {
        counts: normaliseCounts(counts),
        refused,
        notes,
        keys,
        rows: total,
        blocking,
        changes,
        attachmentBytes: files.bytes,
        notImported: { worklogs: stage.worklogs, votes: stage.votes, comments: stage.commentsBeyond, links: ignoredLinks.size },
    };
    const checked: JiraScope = { ...scope, planned: { cycles: cycles.planned, milestones } };
    const done = await runInPmContext(ctx, async (db) => {
        const ok = await WorkImportRepository.claim(
            db,
            ctx,
            row.id,
            ['CHECKING'],
            { status: 'CHECKED', checkedAt: new Date(), progressedAt: new Date(), dryRunCountsJson: summary, scopeEncrypted: JSON.stringify(checked), stagedCount: total + extras.length },
            { bump: true },
        );
        if (!ok) return false;
        await logEvent(db, ctx, {
            action: 'WORK_IMPORT_DRY_RUN_COMPLETED',
            entityType: 'WorkImport',
            entityId: row.id,
            details: 'An import\'s dry run finished',
            detailsJson: { category: 'status_change', entityName: 'WorkImport', fromStatus: 'CHECKING', toStatus: 'CHECKED' },
            metadata: { rows: total, created: countOf(summary.counts, 'WORK_ITEM', 'CREATED'), refused: countOf(summary.counts, 'WORK_ITEM', 'REFUSED'), blocking, sourceKind: 'JIRA' },
        });
        return true;
    });
    return done ? total : 0;
}

/**
 * Which sprints become cycles (decision 726): the sprints this source made
 * cycles of before, while their cycle is still there, then those
 * `chooseSprintCycles` fits among the target team's other cycles.
 */
async function planCycles(db: PrismaTx, ctx: RequestContext, row: WorkImportRow, mapping: JiraMapping, sprints: JiraStagedIssue['sprints']): Promise<{ planned: PlannedCycle[]; kept: Set<string> }> {
    const teamId = mapping.target.kind === 'new' ? mapping.target.teamId : ((await ProjectRepository.getAny(db, ctx, mapping.target.projectId))?.teamId ?? null);
    if (!teamId || sprints.length === 0) return { planned: [], kept: new Set() };
    const records = await ImportedEntityRepository.findMany(db, ctx, sourceOf(row), 'CYCLE', sprints.map((s) => `sprint:${s.id}`));
    const teamCycles = await CycleRepository.list(db, ctx, { teamId });
    const live = new Map(teamCycles.map((c) => [c.id, c]));
    const mine = records.flatMap((r) => {
        const c = live.get(r.recordId);
        return c ? [{ sprintId: r.sourceEntityId.slice('sprint:'.length), name: c.name ?? '', startsOn: dayKey(c.startsOn), endsOn: dayKey(c.endsOn) }] : [];
    });
    const kept = new Set(mine.map((c) => c.sprintId));
    const chosen = chooseSprintCycles(
        sprints.filter((s) => !kept.has(s.id)),
        teamCycles.map((c) => ({ startsOn: dayKey(c.startsOn), endsOn: dayKey(c.endsOn) })),
        dayKey(cycleToday()),
        CYCLE_MAX_DAYS,
    );
    return { planned: [...mine, ...chosen].sort((a, b) => (a.sprintId < b.sprintId ? -1 : 1)), kept };
}

/** The milestones this source's records name that the project still holds, by the record's id in the source. */
async function heldMilestones(db: PrismaTx, ctx: RequestContext, row: WorkImportRow, projectId: string | null, versionIds: readonly string[]): Promise<{ records: Map<string, ImportedEntityRow>; held: Set<string> }> {
    const records = await ImportedEntityRepository.findMany(db, ctx, sourceOf(row), 'MILESTONE', versionIds.map((id) => `version:${id}`));
    const held = projectId ? await MilestoneRepository.heldIds(db, ctx, projectId, records.map((r) => r.recordId)) : new Set<string>();
    return { records: new Map(records.map((e) => [e.sourceEntityId, e])), held };
}

/** Each version's milestone: this source's earlier one, or one of the same name, is kept. */
async function predictMilestones(db: PrismaTx, ctx: RequestContext, row: WorkImportRow, cat: Catalogue, milestones: readonly PlannedMilestone[]): Promise<ImportEntityOutcome[]> {
    const projectId = cat.project?.id ?? null;
    const { records, held } = await heldMilestones(db, ctx, row, projectId, milestones.map((m) => m.versionId));
    const made = new Set<string>();
    const out: ImportEntityOutcome[] = [];
    for (const m of milestones) {
        const record = records.get(`version:${m.versionId}`);
        const name = importedMilestoneName(m.name);
        // guardrail-allow: n+1 — one name lookup per version the items name (at most the catalogue's 1,000).
        const there = (record && held.has(record.recordId)) || made.has(name) || (projectId !== null && (await MilestoneRepository.idByName(db, ctx, projectId, name)) !== null);
        made.add(name);
        out.push(there ? 'UNCHANGED' : 'CREATED');
    }
    return out;
}

/** What the plan made of each issue, and the item an earlier import wrote for it. */
interface PlannedIssues {
    outcomeOf: Map<string, ImportEntityOutcome>;
    itemOf: Map<string, string>;
}

const isWritten = (issues: PlannedIssues, issueId: string): boolean => {
    const outcome = issues.outcomeOf.get(issueId);
    return outcome !== undefined && outcome !== 'REFUSED' && outcome !== 'SKIPPED';
};

interface ExtraRow {
    kind: Extract<ImportEntityKind, 'RELATION' | 'ATTACHMENT'>;
    sourceEntityId: string;
    payload: JiraStagedRelation | JiraStagedAttachment;
    code: string | null;
    outcome: ImportEntityOutcome;
}

/** The ids among these this source has a record of, 100 a read. */
async function recorded(db: PrismaTx, ctx: RequestContext, row: WorkImportRow, kind: ExtraRow['kind'], ids: readonly string[]): Promise<Set<string>> {
    const out = new Set<string>();
    for (let i = 0; i < ids.length; i += PLAN_PAGE) { // guardrail-allow: n+1 — a page of 100 records a read.
        for (const e of await ImportedEntityRepository.findMany(db, ctx, sourceOf(row), kind, ids.slice(i, i + PLAN_PAGE))) out.add(e.sourceEntityId);
    }
    return out;
}

function onceBy<T>(rows: readonly T[], id: (row: T) => string): T[] {
    return [...new Map([...rows].reverse().map((r) => [id(r), r])).values()].reverse();
}

/** The links' planned outcomes (decision 726), each once by its id, in the order the issues gave them. */
async function planRelations(db: PrismaTx, ctx: RequestContext, row: WorkImportRow, read: readonly JiraStagedRelation[], issues: PlannedIssues): Promise<ExtraRow[]> {
    const relations = onceBy(read, (r) => r.linkId);
    const records = await recorded(db, ctx, row, 'RELATION', relations.map((r) => `link:${r.linkId}`));
    const blocks = new Map<string, string[]>();
    const out: ExtraRow[] = [];
    for (const r of relations) {
        const sourceEntityId = `link:${r.linkId}`;
        let code: string | null = null;
        let outcome: ImportEntityOutcome = 'CREATED';
        if (!issues.outcomeOf.has(r.fromIssueId) || !issues.outcomeOf.has(r.toIssueId)) code = 'LINK_OUTSIDE_IMPORT';
        else if (!isWritten(issues, r.fromIssueId) || !isWritten(issues, r.toIssueId)) code = 'LINK_END_NOT_IMPORTED';
        else if (records.has(sourceEntityId)) outcome = 'UNCHANGED';
        else if (r.fromIssueId === r.toIssueId || (r.type === 'BLOCKS' && closesBlocksCycle(blocks, r.fromIssueId, r.toIssueId))) code = 'WOULD_CYCLE';
        else {
            const a = issues.itemOf.get(r.fromIssueId);
            const b = issues.itemOf.get(r.toIssueId);
            if (a && b) {
                const [f, t] = r.type === 'RELATES' && !(a < b) ? [b, a] : [a, b];
                // guardrail-allow: n+1 — only a link both of whose items an earlier import wrote (an import again).
                if (await WorkItemRelationRepository.find(db, ctx, r.type, f, t)) outcome = 'UNCHANGED';
            }
        }
        if (r.type === 'BLOCKS' && code === null) blocks.set(r.fromIssueId, [...(blocks.get(r.fromIssueId) ?? []), r.toIssueId]);
        out.push({ kind: 'RELATION', sourceEntityId, payload: r, code, outcome: code ? 'REFUSED' : outcome });
    }
    return out;
}

/** The attachments' planned outcomes (decision 736): the workspace's switch, the store, its limits and the item's cap. */
async function planAttachments(db: PrismaTx, ctx: RequestContext, row: WorkImportRow, read: readonly JiraStagedAttachment[], issues: PlannedIssues): Promise<{ rows: ExtraRow[]; bytes: number }> {
    const attachments = onceBy(read, (a) => a.attachmentId);
    const settings = await FileRepository.settings(db, ctx);
    const limits = effectiveLimits(fileCeilings(), settings);
    const usage = await FileRepository.usage(db, ctx);
    let room = limits.maxWorkspaceBytes - usage.byteCount - usage.reservedByteCount;
    const off = !isPmFilesOpen() || !configuredFileStore() || (settings !== null && !settings.attachmentsOn);
    const records = await recorded(db, ctx, row, 'ATTACHMENT', attachments.map((a) => `attachment:${a.attachmentId}`));
    const held = new Map<string, number>();
    const items = [...new Set(attachments.flatMap((a) => issues.itemOf.get(a.issueId) ?? []))];
    for (let i = 0; i < items.length; i += PLAN_PAGE) {
        // guardrail-allow: n+1 — the files of the items an earlier import wrote, 100 items a read.
        for (const [id, count] of await FileRepository.countOwnOfItems(db, ctx, items.slice(i, i + PLAN_PAGE))) held.set(id, count);
    }
    const perIssue = new Map<string, number>();
    const rows: ExtraRow[] = [];
    let bytes = 0;
    for (const a of attachments) {
        const sourceEntityId = `attachment:${a.attachmentId}`;
        const item = issues.itemOf.get(a.issueId);
        const count = perIssue.get(a.issueId) ?? (item ? (held.get(item) ?? 0) : 0);
        const size = BigInt(a.size);
        let code: string | null = null;
        let outcome: ImportEntityOutcome = 'CREATED';
        if (!isWritten(issues, a.issueId)) code = 'ITEM_NOT_IMPORTED';
        else if (records.has(sourceEntityId)) outcome = 'UNCHANGED';
        else if (off) code = 'ATTACHMENTS_OFF';
        else if (a.size === 0) code = 'FILE_EMPTY';
        else if (size > limits.maxFileBytes) code = 'FILE_TOO_LARGE';
        else if (count >= ATTACHMENTS_PER_PARENT) code = 'ATTACHMENTS_FULL';
        else if (size > room) code = 'FILE_LIMIT_REACHED';
        else {
            room -= size;
            bytes += a.size;
            perIssue.set(a.issueId, count + 1);
        }
        rows.push({ kind: 'ATTACHMENT', sourceEntityId, payload: a, code, outcome: code ? 'REFUSED' : outcome });
    }
    return { rows, bytes };
}

// ─── The import ────────────────────────────────────────────────────────────

/** How the item chunk plans an issue. */
export function jiraItemAdapter(mapping: JiraMapping, cat: Catalogue): ItemAdapter {
    return {
        label: 'Jira',
        identity: (payload) => jiraIdentity(payload as JiraStagedIssue),
        plan: (payload) => planJiraIssue(payload as JiraStagedIssue, mapping, cat.pctx),
    };
}

/**
 * The project phase's Jira part (decision 726): the cycles of the sprints the
 * dry run chose and the milestones of the versions its items name, each once
 * by its record, in the project phase's transaction.
 */
export async function jiraProjectExtrasInTx(db: PrismaTx, ctx: RequestContext, row: WorkImportRow, projectId: string, counts: ImportCounts): Promise<void> {
    const planned = parseJiraScope(row).planned ?? { cycles: [], milestones: [] };
    const project = await ProjectRepository.getAny(db, ctx, projectId);
    if (!project) throw new ImportStopped('PROJECT_NOT_FOUND');
    /** Record what a source thing became: the earlier record met again, moved to a new row, or a first one. */
    const record = async (kind: 'CYCLE' | 'MILESTONE', sourceEntityId: string, earlier: ImportedEntityRow | undefined, recordId: string, thing: PlannedCycle | PlannedMilestone, created: boolean) => {
        if (earlier) await ImportedEntityRepository.touched(db, ctx, earlier.id, row.id, { recordId });
        else await ImportedEntityRepository.createMany(db, ctx, sourceOf(row), row.id, [{ entityKind: kind, sourceEntityId, recordId, contentHash: sha256(JSON.stringify(thing)) }]);
        addCount(counts, kind, created ? 'CREATED' : 'UNCHANGED');
    };
    if (planned.cycles.length > 0) {
        const records = new Map((await ImportedEntityRepository.findMany(db, ctx, sourceOf(row), 'CYCLE', planned.cycles.map((c) => `sprint:${c.sprintId}`))).map((e) => [e.sourceEntityId, e]));
        const live = new Set((await CycleRepository.list(db, ctx, { teamId: project.teamId })).map((c) => c.id));
        for (const c of planned.cycles) {
            const id = `sprint:${c.sprintId}`;
            const earlier = records.get(id);
            const there = earlier && live.has(earlier.recordId) ? earlier.recordId : null;
            // guardrail-allow: n+1 — one cycle per sprint the dry run chose, through the cycle's own rules.
            const cycleId = there ?? (await createImportedCycleInTx(db, ctx, { teamId: project.teamId, name: c.name, startsOn: c.startsOn, endsOn: c.endsOn }, row.id)).id;
            // guardrail-allow: n+1 — its record, as above.
            await record('CYCLE', id, earlier, cycleId, c, !there);
        }
    }
    if (planned.milestones.length > 0) {
        const { records, held } = await heldMilestones(db, ctx, row, project.id, planned.milestones.map((m) => m.versionId));
        for (const m of planned.milestones) {
            const id = `version:${m.versionId}`;
            const earlier = records.get(id);
            const there = earlier && held.has(earlier.recordId) ? { id: earlier.recordId, created: false } : null;
            // guardrail-allow: n+1 — one milestone per version the items name, through the milestone's own rules.
            const milestone = there ?? (await createImportedMilestoneInTx(db, ctx, { id: project.id, keyPrefix: project.keyPrefix }, { name: m.name, dueDate: m.releaseDate }, row.id));
            // guardrail-allow: n+1 — its record, as above.
            await record('MILESTONE', id, earlier, milestone.id, m, milestone.created);
        }
    }
}

/** What a chunk of links or attachments did, as it goes. */
class ChunkTally {
    readonly counts: ImportCounts = {};
    readonly refused: Record<string, number> = {};
    readonly outcomes: Outcome[] = [];
    readonly created: NewEntity[] = [];

    constructor(private readonly kind: ExtraRow['kind']) {}

    /** A row the dry run refused, by its code. */
    refuse(ordinal: number, code: string): void {
        this.refused[code] = (this.refused[code] ?? 0) + 1;
        this.note(ordinal, 'REFUSED', code);
    }

    note(ordinal: number, outcome: ImportEntityOutcome, code: string | null = null): void {
        this.outcomes.push({ ordinal, outcome, code });
        addCount(this.counts, this.kind, outcome);
    }

    /** What the row became, recorded once by its id in the source. */
    record(row: ChunkRow, recordId: string): void {
        this.created.push({ entityKind: this.kind, sourceEntityId: row.sourceEntityId, recordId, contentHash: sha256(JSON.stringify(row.payload)) });
    }
}

/** Move the chain past a chunk, in its transaction: the records it made, its outcomes, its counts, the next ordinal. */
async function advance(db: PrismaTx, ctx: RequestContext, row: WorkImportRow, cursor: ImportCursor, locked: WorkImportRow, rows: readonly ChunkRow[], tally: ChunkTally): Promise<{ next: number; written: number }> {
    await ImportedEntityRepository.createMany(db, ctx, sourceOf(row), row.id, tally.created);
    await ImportStagedRepository.setOutcomes(db, ctx, row.id, tally.outcomes);
    const next = rows[rows.length - 1]!.ordinal + 1;
    const prior = parseOutcome(locked.outcomeCountsJson) ?? { counts: {}, refused: {}, peopleGone: 0 };
    const refused = { ...prior.refused };
    for (const [code, n] of Object.entries(tally.refused)) refused[code] = (refused[code] ?? 0) + n;
    await WorkImportRepository.claim(db, ctx, row.id, ['IMPORTING'], {
        cursorJson: { ...cursor, phase: 'items', ordinal: next } satisfies ImportCursor as object,
        outcomeCountsJson: { ...prior, counts: normaliseCounts(mergeCounts(parseCounts(prior.counts), tally.counts)), refused },
        progressedAt: new Date(),
    });
    return { next, written: tally.created.length };
}

/** The work items an earlier chunk wrote for these Jira issues, by issue id. */
async function itemsOfIssues(db: PrismaTx, ctx: RequestContext, row: WorkImportRow, issueIds: readonly string[]): Promise<Map<string, string>> {
    const rows = await ImportedEntityRepository.findMany(db, ctx, sourceOf(row), 'WORK_ITEM', [...new Set(issueIds)].map((id) => `id:${id}`));
    return new Map(rows.map((e) => [e.sourceEntityId.slice('id:'.length), e.recordId]));
}

/** The next chunk after one that was written, or nothing more from a chunk the chain had left behind. */
async function goOn(ctx: RequestContext, row: WorkImportRow, done: { next: number; written: number } | null): Promise<ChunkResult> {
    if (!done) return { outcome: 'skipped', rows: 0 };
    await enqueueImportChunk(ctx.tenantId, row.id, done.next);
    return { outcome: 'next', rows: done.written };
}

/** A chunk of relations: under the graph lock, each once by its record. A refusal its dry run did not foresee stops the import. */
export async function jiraRelationsChunk(ctx: RequestContext, row: WorkImportRow, cursor: ImportCursor, rows: readonly ChunkRow[]): Promise<ChunkResult> {
    const write = () =>
        runInPmContext(
            ctx,
            async (db) => {
                const locked = await lockChain(db, ctx, row.id, 'items', cursor.ordinal);
                if (!locked) return null;
                await lockWorkItemGraph(db, ctx.tenantId);
                const records = new Map((await ImportedEntityRepository.findMany(db, ctx, sourceOf(row), 'RELATION', rows.map((r) => r.sourceEntityId))).map((e) => [e.sourceEntityId, e]));
                const items = await itemsOfIssues(db, ctx, row, rows.flatMap((r) => [(r.payload as JiraStagedRelation).fromIssueId, (r.payload as JiraStagedRelation).toIssueId]));
                const tally = new ChunkTally('RELATION');
                for (const r of rows) {
                    if (r.code) {
                        tally.refuse(r.ordinal, r.code);
                        continue;
                    }
                    const earlier = records.get(r.sourceEntityId);
                    if (earlier) {
                        // guardrail-allow: n+1 — one record per relation of the chunk, at most 100.
                        await ImportedEntityRepository.touched(db, ctx, earlier.id, row.id, {});
                        tally.note(r.ordinal, 'UNCHANGED');
                        continue;
                    }
                    const p = r.payload as JiraStagedRelation;
                    const fromId = items.get(p.fromIssueId);
                    const toId = items.get(p.toIssueId);
                    if (!fromId || !toId) throw new ImportStopped('LINK_END_MISSING');
                    // guardrail-allow: n+1 — one relation per link through the relation's own rules, at most 100.
                    const relation = await addImportedRelationInTx(db, ctx, { type: p.type, fromId, toId }, row.id);
                    tally.record(r, relation.id);
                    tally.note(r.ordinal, relation.existed ? 'UNCHANGED' : 'CREATED');
                }
                return advance(db, ctx, row, cursor, locked, rows, tally);
            },
            CHUNK_TX,
        );
    return goOn(ctx, row, await inWorkItemGraphQueue(ctx.tenantId, () => inProjectSequenceQueue(ctx.tenantId, cursor.projectId!, write)));
}

/** A chunk's rows up to the tenth attachment to fetch; the refused among them ride along. */
function attachmentRun(all: readonly ChunkRow[]): ChunkRow[] {
    let fetches = 0;
    const end = all.findIndex((r) => !r.code && ++fetches > ATTACHMENTS_PER_CHUNK);
    return end < 0 ? [...all] : all.slice(0, end);
}

interface FetchedFile {
    temp: string;
    bytes: bigint;
}

const removeAll = async (paths: Iterable<string>) => {
    for (const p of paths) await rm(p, { force: true });
};

/**
 * A chunk of attachments (decision 736): at most ten fetched from the source
 * onto the staging directory before the transaction, then each taken through
 * the module's upload path in it: reserved on the workspace's counter, its
 * pending file made and attached. Each file's malware check is queued after
 * the commit, and nobody can open the file before it. A refusal the dry run
 * did not foresee stops the import.
 */
export async function jiraAttachmentsChunk(ctx: RequestContext, row: WorkImportRow, cursor: ImportCursor, all: readonly ChunkRow[]): Promise<ChunkResult> {
    const rows = attachmentRun(all);
    const records = await runInPmContext(ctx, async (db) => new Map((await ImportedEntityRepository.findMany(db, ctx, sourceOf(row), 'ATTACHMENT', rows.map((r) => r.sourceEntityId))).map((e) => [e.sourceEntityId, e])));
    const fetched = new Map<string, FetchedFile>();
    const moved: string[] = [];
    const uploads: string[] = [];
    try {
        await fetchAttachments(ctx, row, rows.filter((r) => !r.code && !records.has(r.sourceEntityId)), fetched);
        const done = await inProjectSequenceQueue(ctx.tenantId, cursor.projectId!, () =>
            runInPmContext(
                ctx,
                async (db) => {
                    const locked = await lockChain(db, ctx, row.id, 'items', cursor.ordinal);
                    if (!locked) return null;
                    const items = await itemsOfIssues(db, ctx, row, rows.map((r) => (r.payload as JiraStagedAttachment).issueId));
                    const tally = new ChunkTally('ATTACHMENT');
                    for (const r of rows) {
                        if (r.code) {
                            tally.refuse(r.ordinal, r.code);
                            continue;
                        }
                        const earlier = records.get(r.sourceEntityId);
                        if (earlier) {
                            // guardrail-allow: n+1 — one record per attachment of the chunk, at most 100.
                            await ImportedEntityRepository.touched(db, ctx, earlier.id, row.id, {});
                            tally.note(r.ordinal, 'UNCHANGED');
                            continue;
                        }
                        const { issueId, fileName } = r.payload as JiraStagedAttachment;
                        const itemId = items.get(issueId);
                        const file = fetched.get(r.sourceEntityId);
                        if (!itemId || !file) throw new ImportStopped('ITEM_NOT_IMPORTED');
                        // guardrail-allow: n+1 — one upload per attachment, at most ten a chunk, under the usage row's lock.
                        const made = await uploadInTx(db, ctx, itemId, fileName, file, moved);
                        uploads.push(made.uploadId);
                        tally.record(r, made.attachmentId);
                        tally.note(r.ordinal, 'CREATED');
                    }
                    return advance(db, ctx, row, cursor, locked, rows, tally);
                },
                CHUNK_TX,
            ),
        );
        if (done) {
            // Committed: the moved bytes are their uploads' now, whatever fails after this.
            moved.length = 0;
            for (const uploadId of uploads) await queueFileCheck(ctx.tenantId, uploadId);
        }
        await removeAll(moved);
        return await goOn(ctx, row, done);
    } catch (err) {
        // The transaction did not commit: every byte it moved goes with it.
        await removeAll(moved);
        if (err instanceof IntegrationRateLimitedError) {
            const wait = waitFor(err);
            await noteWait(ctx, row, wait);
            await enqueueImportChunk(ctx.tenantId, row.id, cursor.ordinal, { delay: wait, suffix: `w${Date.now()}` });
            return { outcome: 'waiting', rows: 0 };
        }
        await onSourceError(ctx, row, err);
        throw err;
    } finally {
        await removeAll([...fetched.values()].map((f) => f.temp));
    }
}

/** Fetch the attachments onto the staging directory, each cut off past the workspace's file limit, once the store and the scanner answer. */
async function fetchAttachments(ctx: RequestContext, row: WorkImportRow, rows: readonly ChunkRow[], into: Map<string, FetchedFile>): Promise<void> {
    if (rows.length === 0) return;
    if (!isPmFilesOpen()) throw new ImportStopped('ATTACHMENTS_OFF');
    await assertUploadable(BigInt(1));
    const conn = await connectionOf(ctx, row);
    const limits = effectiveLimits(fileCeilings(), await runInPmContext(ctx, (db) => FileRepository.settings(db, ctx)));
    await mkdir(uploadStagingRoot(), { recursive: true, mode: 0o700 });
    for (const r of rows) {
        const temp = path.join(uploadStagingRoot(), `import-${randomUUID()}.part`);
        into.set(r.sourceEntityId, { temp, bytes: BigInt(0) });
        // guardrail-allow: n+1 — one download per attachment, at most ten a chunk.
        const bytes = await downloadJiraAttachment(conn, (r.payload as JiraStagedAttachment).attachmentId, temp, limits.maxFileBytes);
        if (bytes === BigInt(0)) throw new ImportStopped('FILE_EMPTY');
        into.set(r.sourceEntityId, { temp, bytes });
    }
}

/** One fetched file through the upload path: reserved, its bytes put where the check reads them, its pending file made and attached. */
async function uploadInTx(db: PrismaTx, ctx: RequestContext, itemId: string, fileName: string, file: FetchedFile, moved: string[]): Promise<{ uploadId: string; attachmentId: string }> {
    const store = configuredFileStore();
    if (!store) throw new ImportStopped('ATTACHMENTS_OFF');
    const now = new Date();
    const { id: uploadId } = await startUploadInTx(db, ctx, { parent: 'WORK_ITEM', place: onItem(itemId), fileName, byteCount: file.bytes }, now);
    await FileRepository.completeUpload(db, ctx, uploadId, now);
    const target = stagedUploadPath(uploadId);
    await rename(file.temp, target);
    moved.push(target);
    const upload = await FileRepository.lockUpload(db, ctx, uploadId);
    const made = upload ? await makeFileInTx(db, ctx, upload, store, now) : null;
    if (!made?.attachmentId) throw new ImportStopped('WRITE_REFUSED');
    return { uploadId, attachmentId: made.attachmentId };
}
