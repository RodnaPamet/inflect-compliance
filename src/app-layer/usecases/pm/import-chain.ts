/**
 * What the import's jobs share, whichever source they read (Islestone modules
 * A39a and A39d; from Islestone's `usecases/import/import-run.ts`, sub-phases
 * 5.5a and 5.5b, same licensor): the plan's catalogue, the people's decisions,
 * the staged copy's walk, what a page of rows will become, the chain's lock and
 * its next chunk. `import-run.ts` runs the jobs, `import-issue-run.ts` adds what a
 * tracker's source needs; both write through here, so the import's counts equal the
 * dry run's for either.
 */
import { createHash } from 'node:crypto';

import type { ImportEntityOutcome } from '@prisma/client';

import { enqueue } from '@/app-layer/jobs/queue';
import { visibleProjects } from '@/app-layer/policies/pm/project-visibility';
import { CustomFieldRepository } from '@/app-layer/repositories/pm/CustomFieldRepository';
import {
    ImportedEntityRepository,
    ImportPersonMatchRepository,
    ImportStagedRepository,
    WorkImportRepository,
    type ImportedEntityRow,
    type SourceIdentity,
    type WorkImportRow,
} from '@/app-layer/repositories/pm/ImportRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { ProjectAccessRepository } from '@/app-layer/repositories/pm/ProjectAccessRepository';
import { ProjectRepository } from '@/app-layer/repositories/pm/ProjectRepository';
import { TeamRepository } from '@/app-layer/repositories/pm/TeamRepository';
import { WorkItemRepository } from '@/app-layer/repositories/pm/WorkItemRepository';
import { WorkItemTypeRepository } from '@/app-layer/repositories/pm/WorkItemTypeRepository';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError, notFound } from '@/lib/errors/types';
import { runInPmContext } from '@/lib/pm/db-context';
import { foldValue } from '@/lib/pm/import/csv-mapping';
import { importJobId } from '@/lib/pm/import/job-id';
import { hasAsciiLookalike } from '@/lib/pm/intake/email/address';
import { hashForLookup } from '@/lib/security/encryption';
import { sanitizePlainText } from '@/lib/security/sanitize';

import { loadFieldSets } from './field-set';
import type { CsvRowIdentity, CsvRowPlan, CsvStagedPayload, PlanCustomField, PlannedItem, SourcePeople } from './import-csv-plan';
import type { IssuePlanContext } from './import-issue-plan';
import { peopleOfImportedProject } from './project-access';
import { parseAnyScope, parseCursor, projectEntityIdOf, type ImportCursor, type TargetMapping } from './work-import';

/** A chunk's transaction: up to 100 creates with their comments (decision 735). */
export const CHUNK_TX = { timeout: 120_000, maxWait: 20_000 };
export const STAGE_PAGE = 500;
export const PLAN_PAGE = 100;
/** The people one import names, at most. */
export const MAX_PEOPLE = 5_000;

/** Codes a staged row carries that are notes, not refusals: the row is written without its parent. */
export const PARENT_DROPPED = new Set(['PARENT_NOT_FOUND', 'PARENT_NOT_UNIQUE', 'PARENT_TOO_DEEP', 'PARENT_CYCLE', 'PARENT_REFUSED', 'PARENT_ELSEWHERE']);
export const REFUSAL_CODES = new Set([
    'TITLE_MISSING',
    'TITLE_TOO_LONG',
    'DATE_INVALID',
    'ESTIMATE_INVALID',
    'START_AFTER_DUE',
    'VALUE_INVALID',
    'FIELD_SET_UNMET',
    'DUPLICATE_ROW',
    'IMPORT_CSV_ROW_TOO_WIDE',
    'IMPORT_CSV_CELL_TOO_LONG',
    'OUTSIDE_PROJECT',
]);

export function sha256(text: string): string {
    return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function sourceOf(row: Pick<WorkImportRow, 'sourceKind' | 'sourceWorkspaceId'>): SourceIdentity {
    return { sourceKind: row.sourceKind, sourceWorkspaceId: row.sourceWorkspaceId };
}

/** The import stops with this code (`WorkImport.failureCode`); the page words it. Never a message, which may quote the source. */
export class ImportStopped extends Error {
    constructor(readonly reason: string) {
        super(reason);
        this.name = 'ImportStopped';
    }
}

export interface ImportJobResult {
    importId: string;
    outcome: 'done' | 'next' | 'skipped' | 'failed' | 'waiting';
    rows: number;
}

// ─── The project ───────────────────────────────────────────────────────────

/** Undone imports of one source looked through for the project that holds a prefix; past these the prefix counts as another's. */
const UNDONE_LOOKED_AT = 200;

/** What a mapping's "new project" comes to: the one an earlier import of the source made, or one made now. */
export interface ProjectPlan {
    /** The record of the source's project, when an import ever made it. */
    entity: ImportedEntityRow | null;
    /** The project the import goes on with, deleted or not; null when it makes one. */
    project: { id: string; keyPrefix: string; teamId: string; deletedAt: Date | null } | null;
    /** For one made now: the project its prefix is taken back from; null when the prefix was never used. */
    prefixFrom: string | null;
    /** For one made now: the earlier project of the source, where that was private (8.4d). The new one is private to its people. */
    privateLike: string | null;
    /** Why the mapping cannot be followed. */
    refusal: 'KEY_PREFIX_TAKEN' | 'IMPORT_PROJECT_STILL_HERE' | null;
}

/**
 * The project of a mapping whose target is a new one (Islestone's decision 725;
 * f4). A source's project is made once: an import again goes on with it, brought
 * back if somebody deleted it. After an undo, or once the purge took it, it is
 * made anew as the mapping says, and may take its old prefix back. The one
 * exception is a project the undo left because somebody's work is in it: the same
 * prefix goes on with that one. A mapping that asks for another team or prefix
 * than a project it must go on with is refused, never quietly not followed.
 */
export async function planProject(db: PrismaTx, ctx: RequestContext, row: WorkImportRow, target: Extract<TargetMapping['target'], { kind: 'new' }>): Promise<ProjectPlan> {
    const [entity = null] = await ImportedEntityRepository.findMany(db, ctx, sourceOf(row), 'PROJECT', [projectEntityIdOf(row)]);
    const project = entity ? await ProjectRepository.getAny(db, ctx, entity.recordId) : null;
    const holder = await ProjectRepository.projectIdForPrefix(db, ctx, target.keyPrefix);
    const itsOwn = project !== null && holder?.projectId === project.id;
    if (project && (entity!.undoneAt === null || (project.deletedAt === null && itsOwn))) {
        const followed = itsOwn && project.teamId === target.teamId;
        return { entity, project, prefixFrom: null, privateLike: null, refusal: followed ? null : 'IMPORT_PROJECT_STILL_HERE' };
    }
    const taken = holder !== null && ((await isHere(db, ctx, holder.projectId)) || !(holder.projectId === entity?.recordId || (await wasUndoneProject(db, ctx, row, holder.projectId))));
    const makes = { entity, project: null };
    if (taken) return { ...makes, prefixFrom: null, privateLike: null, refusal: 'KEY_PREFIX_TAKEN' };
    // What the source came to before, and what held its prefix: where either was private, so is this one.
    const earlier = [...(entity ? [entity.recordId] : []), ...(holder ? [holder.projectId] : [])];
    const { privateIds } = await ProjectAccessRepository.accessOf(db, ctx.tenantId, [], earlier);
    return { ...makes, prefixFrom: holder?.projectId ?? null, privateLike: earlier.find((id) => privateIds.includes(id)) ?? null, refusal: null };
}

/** How many people will be in the private project an import makes (8.4d), whoever imports among them; undefined for one that is not. */
export async function peopleOfPlan(db: PrismaTx, ctx: RequestContext, plan: ProjectPlan | null): Promise<number | undefined> {
    if (!plan?.privateLike) return undefined;
    return (await peopleOfImportedProject(db, ctx, plan.privateLike)).length;
}

/** What the import does with its project. */
export const projectOutcome = ({ project }: ProjectPlan): ImportEntityOutcome => (project === null ? 'CREATED' : project.deletedAt ? 'RESTORED' : 'UNCHANGED');

/** Whether a project is there and not deleted. */
async function isHere(db: PrismaTx, ctx: RequestContext, projectId: string): Promise<boolean> {
    const project = await ProjectRepository.getAny(db, ctx, projectId);
    return project !== null && project.deletedAt === null;
}

/** Whether an undone import of the same project of the same source made this one: a prefix tried and undone is still the source's. */
async function wasUndoneProject(db: PrismaTx, ctx: RequestContext, row: WorkImportRow, projectId: string): Promise<boolean> {
    const mine = projectEntityIdOf(row);
    const undone = await WorkImportRepository.undoneOfSource(db, ctx, sourceOf(row), UNDONE_LOOKED_AT);
    return undone.some((u) => {
        const cursor = parseCursor(u);
        return cursor?.projectId === projectId && cursor.madeProject === true && projectEntityIdOf(u) === mine;
    });
}

// ─── The plan's catalogue ──────────────────────────────────────────────────

export interface Catalogue {
    pctx: IssuePlanContext;
    teamId: string;
    /** The project the items go into, when it exists. */
    project: { id: string; keyPrefix: string } | null;
    /** For a new project: what it comes to, an earlier import's or one made now. */
    projectPlan: ProjectPlan | null;
    /** The import makes the project: an item is made in it unless it is here already, one somebody deleted elsewhere too. */
    fresh: boolean;
    /** Kept numbers (decision 725): only in a project this source's import creates (or created), with its prefix. */
    keepPrefix: string | null;
    lastNumber: number;
    headerCount: number;
}

export async function loadCatalogue(db: PrismaTx, ctx: RequestContext, row: WorkImportRow, mapping: Pick<TargetMapping, 'target'>, people: SourcePeople): Promise<Catalogue> {
    const scope = parseAnyScope(row);
    let teamId: string;
    let project: Catalogue['project'] = null;
    let projectPlan: ProjectPlan | null = null;
    let keepPrefix: string | null = null;
    const cursor = parseCursor(row);
    const inItems = cursor?.phase === 'items';
    if (mapping.target.kind === 'existing') {
        const p = await ProjectRepository.getVisible(db, ctx, await visibleProjects(ctx, db), mapping.target.projectId);
        if (!p || p.deletedAt) throw notFound('Project not found', { reason: 'PROJECT_NOT_FOUND' });
        if (p.archivedAt) throw new ConflictError('The project is archived.', { reason: 'PROJECT_ARCHIVED' });
        teamId = p.teamId;
        project = { id: p.id, keyPrefix: p.keyPrefix };
    } else {
        projectPlan = await planProject(db, ctx, row, mapping.target);
        // Once the project phase has run, the import goes on with what it found, whatever became of the names since.
        if (projectPlan.refusal && !inItems) throw new ImportStopped(projectPlan.refusal);
        project = projectPlan.project;
        teamId = projectPlan.project?.teamId ?? mapping.target.teamId;
        keepPrefix = project?.keyPrefix ?? mapping.target.keyPrefix;
    }
    const [states, types] = await Promise.all([TeamRepository.listStates(db, ctx, teamId), WorkItemTypeRepository.list(db, ctx)]);
    const live = states.filter((s) => !s.archivedAt);
    const defaultState = await TeamRepository.defaultState(db, ctx, teamId);
    const estimateUnit = (await TeamRepository.estimateUnitOf(db, ctx, teamId)) ?? null;
    const customFields = new Map<string, PlanCustomField>();
    if (project && mapping.target.kind === 'existing') {
        for (const f of await CustomFieldRepository.listFields(db, ctx, project.id)) {
            customFields.set(f.id, { id: f.id, type: f.type, options: new Map(f.options.filter((o) => !o.archivedAt).map((o) => [foldValue(o.name), o.id])) });
        }
    }
    const typeIds = new Set(types.map((t) => t.id));
    const fieldSets = await loadFieldSets(db, ctx, [...typeIds], project?.id ?? `new-${row.id}`, estimateUnit);
    return {
        pctx: {
            states: new Map(live.map((s) => [s.id, { category: s.category }])),
            defaultStateId: defaultState?.id ?? null,
            typeIds,
            estimateUnit,
            people,
            customFields,
            fieldSets,
            cycleSprints: new Set(scope.kind !== 'csv' ? (scope.planned?.cycles ?? []).map((c) => c.sprintId) : []),
            projectKey: scope.kind === 'jira' ? scope.catalogue.project.key : null,
        },
        teamId,
        project: project && { id: project.id, keyPrefix: project.keyPrefix },
        projectPlan,
        // In the items phase the project is there: the cursor says whether this import made it.
        fresh: inItems ? cursor.madeProject === true : projectPlan !== null && project === null,
        keepPrefix,
        lastNumber: project ? await ProjectRepository.lastNumber(db, ctx, project.id) : 0,
        headerCount: scope.kind === 'csv' ? scope.shape.headers.length : 0,
    };
}

/**
 * How a person the file names is kept: a keyed hash of the folded name or
 * address, so the match table holds no address in the clear.
 */
const personKey = (sourcePerson: string) => hashForLookup(sourcePerson);

/** The people's current answers: a decision, else the suggestion (the plan's assignee and authors). */
export async function peopleDecisions(db: PrismaTx, ctx: RequestContext, importId: string): Promise<SourcePeople & { matched: string[] }> {
    const byKey = new Map((await ImportPersonMatchRepository.list(db, ctx, importId, MAX_PEOPLE)).map((r) => [r.sourceUserId, r.matchedUserId]));
    const asked = new Map<string, string | null>();
    return {
        matched: [...new Set([...byKey.values()].flatMap((id) => (id ? [id] : [])))],
        get(sourcePerson) {
            let userId = asked.get(sourcePerson);
            if (userId === undefined) {
                userId = byKey.get(personKey(sourcePerson)) ?? null;
                asked.set(sourcePerson, userId);
            }
            return userId;
        },
    };
}

// ─── The staged copy and the people ────────────────────────────────────────

/** Every staged row, in its order, as `each` keeps it. */
export async function readAllStaged<T, P = CsvStagedPayload>(ctx: RequestContext, importId: string, each: (r: { id: string; payload: P }) => T): Promise<T[]> {
    const out: T[] = [];
    let from = 0;
    for (;;) {
        // guardrail-allow: n+1 — the staged copy's walk, 500 rows a page in their order (at most 100,000 rows).
        const page = await runInPmContext(ctx, (db) => ImportStagedRepository.page(db, ctx, importId, from, STAGE_PAGE));
        for (const r of page) out.push(each({ id: r.id, payload: JSON.parse(r.payloadEncrypted) as P }));
        if (page.length < STAGE_PAGE) break;
        from = page[page.length - 1]!.ordinal + 1;
    }
    return out;
}

/** The people's suggestions (decision 728): an exact address of a member the project's records may name (`projectId`, null when the import makes the project), never a look-alike. `people` maps the source person to their name as written and the address the source gives, if any. */
export async function matchPeople(db: PrismaTx, ctx: RequestContext, row: WorkImportRow, projectId: string | null, people: ReadonlyMap<string, { written: string; email: string | null }>): Promise<void> {
    const existing = new Map((await ImportPersonMatchRepository.list(db, ctx, row.id, MAX_PEOPLE)).map((r) => [r.sourceUserId, r]));
    // An import again starts from the previous import's decisions.
    const previous = new Map(row.previousImportId ? (await ImportPersonMatchRepository.list(db, ctx, row.previousImportId, MAX_PEOPLE)).map((r) => [r.sourceUserId, r]) : []);
    const named = [...people].slice(0, MAX_PEOPLE).map(([sourcePerson, { written, email }]) => {
        const address = (email ?? '').trim();
        return { key: personKey(sourcePerson), written, emailHash: address.includes('@') && !hasAsciiLookalike(address) ? hashForLookup(address) : null };
    });
    const members = await PmMemberRepository.nameableByEmailHashes(db, ctx, projectId, named.flatMap((p) => (p.emailHash ? [p.emailHash] : [])));
    await ImportPersonMatchRepository.replace(
        db,
        ctx,
        row.id,
        named.map((p) => {
            // The name as the file wrote it, cleaned as every stored name is (shown as text on the import's page).
            const displayNameEncrypted = sanitizePlainText(p.written).trim().slice(0, 200) || '-';
            const kept = existing.get(p.key) ?? previous.get(p.key);
            if (kept?.decidedByUserId) return { sourceUserId: p.key, displayNameEncrypted, basis: kept.basis, matchedUserId: kept.matchedUserId, decidedByUserId: kept.decidedByUserId };
            const matchedUserId = (p.emailHash && members.get(p.emailHash)) || null;
            return { sourceUserId: p.key, displayNameEncrypted, basis: matchedUserId ? ('EMAIL' as const) : ('NOBODY' as const), matchedUserId, decidedByUserId: null };
        }),
    );
}

// ─── What a row will become ────────────────────────────────────────────────

/** Where a page's items go: the project, when it exists, and whether this import makes it. */
export type ItemPlace = Pick<Catalogue, 'project' | 'fresh'>;

/** The key number each written row takes, as the write takes it, counted ahead for the dry run. */
export class NumberPlan {
    readonly keys = { kept: 0, renumbered: 0 };
    private last: number;

    constructor(private readonly cat: Pick<Catalogue, 'keepPrefix' | 'lastNumber'>) {
        this.last = cat.lastNumber;
    }

    /** A row made now. `given` is the number its deleted copy gives back, which costs the copy the next one. */
    take(ident: Pick<CsvRowIdentity, 'keyPrefix' | 'keyNumber'>, given: number | null): void {
        const own = this.cat.keepPrefix !== null && ident.keyPrefix === this.cat.keepPrefix ? ident.keyNumber : null;
        const number = given ?? (own !== null && own > this.last ? own : this.last + 1);
        this.last = given === null ? number : this.last + 1;
        if (own !== null) this.keys[number === own ? 'kept' : 'renumbered']++;
    }
}

export interface PredictedPage {
    items: ImportEntityOutcome[];
    /** The comments this source wrote before on an item that is still here. */
    comments: Set<string>;
    entities: Map<string, ImportedEntityRow>;
    /** The number each row made now takes back from its deleted copy in the same project, or null. */
    given: Array<number | null>;
    /** Whether each row's item is here, in another project than the import's. */
    elsewhere: boolean[];
}

/**
 * What a page of planned rows will be (decision 732; f4): created when the
 * source never wrote it, or an undo or the end of its project took it; unchanged
 * when its fields are the same; updated when nobody changed the item since; kept
 * when someone did; skipped when someone deleted it.
 */
export async function predictPage(
    db: PrismaTx,
    ctx: RequestContext,
    row: WorkImportRow,
    place: ItemPlace,
    planned: ReadonlyArray<{ sourceEntityId: string; plan: PlannedItem }>,
): Promise<PredictedPage> {
    const source = sourceOf(row);
    const entities = new Map((await ImportedEntityRepository.findMany(db, ctx, source, 'WORK_ITEM', planned.map((p) => p.sourceEntityId))).map((e) => [e.sourceEntityId, e]));
    const states = new Map((await WorkItemRepository.importStates(db, ctx, await visibleProjects(ctx, db), [...entities.values()].map((e) => e.recordId))).map((s) => [s.id, s]));
    const seen = planned.map(({ sourceEntityId, plan }) => {
        const entity = entities.get(sourceEntityId);
        const state = entity && states.get(entity.recordId);
        const outcome = itemOutcome(entity, state, plan, place);
        return { outcome, given: outcome === 'CREATED' ? copyOf(entity, state, place)?.number ?? null : null, elsewhere: outcome !== 'CREATED' && outcome !== 'SKIPPED' && state!.projectId !== place.project?.id };
    });
    // A comment of an item made now is made with it, whatever its record says.
    const commentIds = planned.flatMap((p, i) => (seen[i]!.outcome === 'CREATED' ? [] : p.plan.comments.map((c) => c.sourceEntityId)));
    const comments = new Set((await ImportedEntityRepository.findMany(db, ctx, source, 'COMMENT', commentIds)).map((c) => c.sourceEntityId));
    return { items: seen.map((s) => s.outcome), comments, entities, given: seen.map((s) => s.given), elsewhere: seen.map((s) => s.elsewhere) };
}

type ItemState = Awaited<ReturnType<typeof WorkItemRepository.importStates>>[number];

/** Whether the item is there: not deleted, nor in a deleted project, unless that is the one the import brings back. */
const isThere = (state: ItemState, place: ItemPlace): boolean => state.deletedAt === null && (state.project.deletedAt === null || state.projectId === place.project?.id);

/**
 * What becomes of one row. An item that is there is the workspace's: it is
 * updated only while nobody changed it. One that is not there was taken by an
 * undo (its record says so), or had its project made anew around it, and is made
 * again; one somebody deleted from a project that goes on stays deleted.
 */
export function itemOutcome(entity: ImportedEntityRow | undefined, state: ItemState | undefined, plan: Pick<PlannedItem, 'contentHash'>, place: ItemPlace): ImportEntityOutcome {
    if (!entity) return 'CREATED';
    if (!state || !isThere(state, place)) return entity.undoneAt !== null || place.fresh ? 'CREATED' : 'SKIPPED';
    if (entity.contentHash === plan.contentHash) return 'UNCHANGED';
    return state.version === entity.importedVersion ? 'UPDATED' : 'KEPT_EDITED';
}

/** The deleted copy an undo left in the import's own project, whose number the item made in its place takes. */
export function copyOf(entity: ImportedEntityRow | undefined, state: ItemState | undefined, place: ItemPlace): ItemState | null {
    return entity?.undoneAt && state?.deletedAt && state.projectId === place.project?.id ? state : null;
}

// ─── The chain ─────────────────────────────────────────────────────────────

/** The next chunk, by a job id the watchdog shares (never a second chain). */
export async function enqueueImportChunk(tenantId: string, importId: string, ordinal: number, opts: { delay?: number; suffix?: string } = {}): Promise<void> {
    await enqueue(
        'pm-import-write',
        { tenantId, importId, ordinal },
        { jobId: importJobId(importId, `${ordinal < 0 ? 'project' : ordinal}${opts.suffix ?? ''}`), ...(opts.delay ? { delay: opts.delay } : {}) },
    );
}

/** Lock the import and check the chain is where this chunk thinks: else the chunk writes nothing. */
export async function lockChain(db: PrismaTx, ctx: RequestContext, importId: string, phase: ImportCursor['phase'], ordinal: number): Promise<WorkImportRow | null> {
    const row = await WorkImportRepository.lock(db, ctx, importId);
    const cursor = row ? parseCursor(row) : null;
    if (!row || row.status !== 'IMPORTING' || !cursor || cursor.phase !== phase || (phase === 'items' && cursor.ordinal !== ordinal)) return null;
    return row;
}

export interface ChunkRow {
    ordinal: number;
    code: string | null;
    payload: unknown;
    sourceEntityId: string;
    /** The row it is a sub-item of, by its `sourceEntityId`, as the check found it; null for none, or a check made before it was kept. */
    parentSourceEntityId: string | null;
}

/** What the item chunk asks of a source: a staged row's identity and its plan. A CSV row's is the file's columns (`import-csv-plan.ts`), a tracker's issue's its fields (`import-issue-plan.ts`); the chunk is the same for both. */
export interface ItemAdapter {
    /** The source's name in an imported comment's marker ("Imported from CSV", decision 774). */
    label: string;
    identity(payload: unknown): CsvRowIdentity;
    plan(payload: unknown, rowId: string): CsvRowPlan;
}

