/**
 * What every issue tracker's import shares in its plan, pure (Islestone modules
 * A39d and A40a; Islestone's `usecases/import/jira-plan.ts`, sub-phase 5.5b, same
 * licensor; its owner decisions 726 to 731 and 738). A Jira or Linear issue as
 * read becomes one staged row (`StagedIssue`, stored encrypted), and the dry run
 * and the import both plan it here, so the import writes what the dry run
 * counted. Its links and attachments become staged rows of their own after the
 * items. What a source calls things, and how its text reads, are its own words
 * (`IssueWords`: `import-jira-plan.ts`, `import-linear-plan.ts`).
 *
 *   - Identity: `id:<issue id>`, named also by its key; a parent by its id.
 *   - Status, type and priority by the mapping; an unmapped status takes the
 *     team's default state, an unmapped type the default type.
 *   - Labels are the issue's labels and components, its sprints that do not
 *     become cycles ("Sprint: …") and its versions past the first ("Version:
 *     …"); the first version is its milestone, its latest sprint that
 *     becomes a cycle its cycle.
 *   - The estimate is story points on a points team (whole points only) and
 *     the original estimate on an hours team.
 *   - Comments are item text from the source's, each with its author and time;
 *     changes become imported changes of a created item.
 *
 * No database, clock or environment.
 */
import { createHash } from 'node:crypto';

import { AppError } from '@/lib/errors/types';
import { foldValue, readPriority, type ImportPriority } from '@/lib/pm/import/csv-mapping';
import type { JiraMapping } from '@/lib/pm/import/jira-mapping';
import type { ItemTextDocument } from '@/lib/pm/item-text';
import { isClosedCategory, type FieldValues } from '@/lib/pm/work-items/field-sets';

import { checkCreate } from './field-set';
import { CSV_ROW_REFUSALS, hiddenValues, IMPORT_TITLE_MAX, plannedItemHash, type CsvPlanContext, type CsvRowIdentity, type CsvRowPlan, type PlannedChange, type PlannedComment, type PlannedItem, type SourcePeople } from './import-csv-plan';

/** A label's name, at most (the label's own bound). */
const LABEL_MAX = 50;

/** What a source calls things, and how its text reads. */
export interface IssueWords {
    /** Before a person's id among the import's people. */
    person: string;
    /** The label a cycle, or a version past the first, becomes, by its name. */
    cycleLabel(name: string): string;
    versionLabel(name: string): string;
    /** A description or a comment as item text, and as plain text of at most `max` characters. */
    toItemText(body: unknown): { document: ItemTextDocument | null };
    plainText(body: unknown, max: number): string;
}

/** What the plan reads of a source's mapping: both trackers' have it. */
export type IssueMapping = Pick<JiraMapping, 'target' | 'statuses' | 'types' | 'defaultTypeId' | 'priorities' | 'links' | 'defaults'>;
export type IssueLinkTarget = IssueMapping['links'][string];

export interface IssuePerson {
    /** The person's id in the source; null for one who has none there (an integration's comment), who is a name only. */
    accountId: string | null;
    name: string;
    /** Only when the source shows it (Jira's profile visibility often hides it). */
    email: string | null;
}

/** Jira's sprint, Linear's cycle. */
export interface StagedSprint {
    id: string;
    name: string;
    state: string;
    startDate: string | null;
    endDate: string | null;
}

/** One issue as the import keeps it (the staged row's payload). */
export interface StagedIssue {
    kind: 'issue';
    v: 1;
    issueId: string;
    key: string;
    summary: string;
    /** The source's document as read (Jira's ADF, Linear's Markdown), or null. */
    description: unknown;
    typeId: string | null;
    statusId: string | null;
    statusCategory: string | null;
    priority: string | null;
    assignee: IssuePerson | null;
    labels: string[];
    components: string[];
    versions: Array<{ id: string; name: string; releaseDate: string | null }>;
    parentId: string | null;
    dueDate: string | null;
    startDate: string | null;
    created: string | null;
    resolved: string | null;
    statusChanged: string | null;
    storyPoints: number | null;
    originalEstimateSeconds: number | null;
    sprints: StagedSprint[];
    comments: Array<{ id: string; author: IssuePerson | null; created: string | null; body: unknown }>;
    /** Comments the source holds past the import's bound (counted, not imported). */
    commentsBeyond: number;
    changes: Array<{ id: string; author: IssuePerson | null; created: string; items: Array<{ field: string; from: string | null; to: string | null }> }>;
    /** Links, read as "from blocks to" whatever side the source gave them on. */
    links: Array<{ id: string; typeId: string; fromIssueId: string; toIssueId: string; fromKey?: string; toKey?: string }>;
    attachments: Array<{ id: string; filename: string; size: number; mimeType: string | null; url?: string; unavailable?: true }>;
}

export interface StagedRelation {
    kind: 'relation';
    v: 1;
    linkId: string;
    type: Exclude<IssueLinkTarget, 'ignore'>;
    fromIssueId: string;
    toIssueId: string;
    /** The issues' keys, when the source gives them: what the refused row is called. */
    fromKey?: string;
    toKey?: string;
}

export interface StagedAttachment {
    kind: 'attachment';
    v: 1;
    attachmentId: string;
    issueId: string;
    fileName: string;
    size: number;
    mimeType: string | null;
    /** The file's address, when its id is not enough to fetch it (Linear's). */
    url?: string;
    /** The source did not give the file, or its size, when it was read. */
    unavailable?: true;
}

export type StagedPayload = StagedIssue | StagedRelation | StagedAttachment;

/** The codes a tracker's dry run plans as refusals: an issue's as a row's, a link's and an attachment's. */
export const ISSUE_REFUSAL_CODES = [
    ...CSV_ROW_REFUSALS,
    'LINK_OUTSIDE_IMPORT',
    'LINK_END_NOT_IMPORTED',
    'WOULD_CYCLE',
    'ITEM_NOT_IMPORTED',
    'ATTACHMENTS_OFF',
    'FILE_UNAVAILABLE',
    'FILE_EMPTY',
    'FILE_TOO_LARGE',
    'FILE_LIMIT_REACHED',
    'ATTACHMENTS_FULL',
] as const;

/** What a staged row is called on the import's page: the issue's key and summary, a link, a file's name. */
export function stagedTitle(p: StagedPayload): string {
    if (p.kind === 'issue') return `${p.key} ${p.summary}`.slice(0, 200);
    if (p.kind === 'relation') return `${p.type === 'BLOCKS' ? 'Blocks' : 'Relates'}: ${p.fromKey ?? p.fromIssueId} → ${p.toKey ?? p.toIssueId}`.slice(0, 200);
    return p.fileName.slice(0, 200);
}

/** A source's value as a calendar day, an instant or a number, or null. */
export function dayOf(raw: unknown): string | null {
    return typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : null;
}

export function instantOf(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    const t = new Date(raw);
    return Number.isNaN(t.getTime()) ? null : t.toISOString();
}

export function numberOf(raw: unknown): number | null {
    return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
}

// ─── Identity and people ───────────────────────────────────────────────────

const KEY = /^([A-Z][A-Z0-9_]{0,63})-([1-9]\d{0,8})$/;

/** The issue's identity: its id, named also by its key; a parent named by its id. */
export function issueIdentity(p: StagedIssue): CsvRowIdentity {
    const m = KEY.exec(p.key);
    return {
        sourceEntityId: `id:${p.issueId}`,
        sourceKey: m ? p.key : null,
        keyNumber: m ? Number(m[2]) : null,
        keyPrefix: m ? m[1]! : null,
        parentRef: p.parentId,
        names: m ? [`id:${p.issueId}`, `key:${p.key}`] : [`id:${p.issueId}`],
    };
}

/** A person's id in the import's people (decision 728); null for a name with no person behind it. */
export function issuePersonId(words: IssueWords, person: IssuePerson): string | null {
    return person.accountId === null ? null : `${words.person}${person.accountId}`.slice(0, 200);
}

/** The member a source person was matched to, or null. */
function memberOf(words: IssueWords, person: IssuePerson | null, people: SourcePeople): string | null {
    const id = person && issuePersonId(words, person);
    return id ? (people.get(id) ?? null) : null;
}

/** The people an issue names: its assignee and its comments' authors (decision 728). */
export function issuePeople(words: IssueWords, p: StagedIssue): Array<{ id: string; written: string; email: string | null }> {
    return [p.assignee, ...p.comments.map((c) => c.author)].flatMap((person) => {
        const id = person && issuePersonId(words, person);
        return id ? [{ id, written: person.name, email: person.email }] : [];
    });
}

// ─── Sprints and versions ──────────────────────────────────────────────────

export interface PlannedCycle {
    sprintId: string;
    name: string;
    startsOn: string;
    endsOn: string;
}

/**
 * Which sprints become cycles (decision 726): one with both dates, ending
 * today or later, at most `maxDays` long, overlapping no cycle of the team
 * and no sprint chosen before it (earliest start first). The rest become
 * labels.
 */
export function chooseSprintCycles(
    sprints: readonly StagedSprint[],
    teamCycles: ReadonlyArray<{ startsOn: string; endsOn: string }>,
    today: string,
    maxDays: number,
): PlannedCycle[] {
    const byId = new Map<string, StagedSprint>();
    for (const s of sprints) if (!byId.has(s.id)) byId.set(s.id, s);
    const candidates = [...byId.values()]
        .filter((s) => s.startDate && s.endDate && s.startDate <= s.endDate && s.endDate >= today)
        .filter((s) => (Date.parse(s.endDate!) - Date.parse(s.startDate!)) / 86_400_000 + 1 <= maxDays)
        .sort((a, b) => (a.startDate! < b.startDate! ? -1 : a.startDate! > b.startDate! ? 1 : a.id < b.id ? -1 : 1));
    const taken = teamCycles.map((c) => [c.startsOn, c.endsOn] as const);
    const out: PlannedCycle[] = [];
    for (const s of candidates) {
        if (taken.some(([a, b]) => s.startDate! <= b && s.endDate! >= a)) continue;
        taken.push([s.startDate!, s.endDate!]);
        out.push({ sprintId: s.id, name: s.name || `Sprint ${s.id}`, startsOn: s.startDate!, endsOn: s.endDate! });
    }
    return out;
}

/** The issue's first version (by release date, then name): its milestone. */
function firstVersion(p: StagedIssue): StagedIssue['versions'][number] | null {
    const sorted = [...p.versions].sort((a, b) => (a.releaseDate ?? '9999').localeCompare(b.releaseDate ?? '9999') || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    return sorted[0] ?? null;
}

// ─── The plan ──────────────────────────────────────────────────────────────

export interface IssuePlanContext extends CsvPlanContext {
    /** The sprints that become cycles (by sprint id). */
    cycleSprints: ReadonlySet<string>;
    /** The chosen Jira project's key: an issue a JQL filter brought from another project is refused `OUTSIDE_PROJECT`; null when a source reads one project only. */
    projectKey: string | null;
}

/** The comment's identity, its text and its document. */
function plannedComments(p: StagedIssue, words: IssueWords, people: SourcePeople): PlannedComment[] {
    const out: PlannedComment[] = [];
    for (const c of p.comments) {
        const converted = words.toItemText(c.body);
        const text = words.plainText(c.body, 30_000);
        if (!converted.document && !text.trim()) continue;
        out.push({
            sourceEntityId: `comment:${c.id}`.slice(0, 512),
            text,
            doc: converted.document,
            authorName: c.author?.name ?? null,
            authorUserId: memberOf(words, c.author, people),
            at: c.created ? new Date(c.created) : null,
        });
    }
    return out;
}

function plannedChanges(p: StagedIssue, words: IssueWords, people: SourcePeople): PlannedChange[] {
    const out: PlannedChange[] = [];
    for (const h of p.changes) {
        const at = new Date(h.created);
        for (const i of h.items) {
            out.push({ at, who: h.author?.name ?? null, whoUserId: memberOf(words, h.author, people), field: i.field, from: i.from, to: i.to });
        }
    }
    return out;
}

/** The hash an import again compares (decision 732's fields: title, description, priority, dates). */
function issueItemHash(item: Pick<PlannedItem, 'title' | 'priority' | 'startDate' | 'dueDate'>, descriptionDoc: unknown): string {
    return plannedItemHash({ ...item, description: descriptionDoc ? createHash('sha256').update(JSON.stringify(descriptionDoc)).digest('hex') : null });
}

/**
 * One issue's plan: refused with the first code that applies, else the
 * create's values. An open item missing a field its type requires, after
 * the mapping's defaults, is `FIELD_SET_UNMET` (decision 738).
 */
export function planIssue(p: StagedIssue, mapping: IssueMapping, pctx: IssuePlanContext, words: IssueWords): CsvRowPlan {
    if (pctx.projectKey && !p.key.startsWith(`${pctx.projectKey}-`)) return { ok: false, code: 'OUTSIDE_PROJECT' };
    const title = sanitiseTitle(p.summary);
    if (!title) return { ok: false, code: 'TITLE_MISSING' };
    if (title.length > IMPORT_TITLE_MAX) return { ok: false, code: 'TITLE_TOO_LONG' };

    const converted = words.toItemText(p.description);
    const descriptionDoc = converted.document;
    const description = descriptionDoc ? null : (mapping.defaults.description ?? null);

    const typeId = (p.typeId && mapping.types[p.typeId]) || mapping.defaultTypeId;
    if (!pctx.typeIds.has(typeId)) return { ok: false, code: 'VALUE_INVALID' };
    const stateId = (p.statusId && mapping.statuses[p.statusId]) || pctx.defaultStateId;
    const state = stateId ? pctx.states.get(stateId) : undefined;
    if (!stateId || !state) return { ok: false, code: 'VALUE_INVALID' };

    const priority: ImportPriority = p.priority ? readPriority(p.priority, mapping.priorities) : (mapping.defaults.priority ?? 'NONE');
    const assigneeId = p.assignee ? memberOf(words, p.assignee, pctx.people) : (mapping.defaults.assigneeId ?? null);

    // Sprints: the latest that becomes a cycle is the item's cycle; the rest are labels.
    const cycleSprint = [...p.sprints].reverse().find((s) => pctx.cycleSprints.has(s.id)) ?? null;
    const version = firstVersion(p);
    const labels: string[] = [];
    const folded = new Set<string>();
    const addLabel = (name: string) => {
        const n = name.replace(/\s+/g, ' ').trim().slice(0, LABEL_MAX);
        const f = foldValue(n);
        if (!f || folded.has(f)) return;
        folded.add(f);
        labels.push(n);
    };
    for (const l of p.labels) addLabel(l);
    for (const c of p.components) addLabel(c);
    for (const s of p.sprints) if (s.id !== cycleSprint?.id) addLabel(words.cycleLabel(s.name || s.id));
    for (const v of p.versions) if (v.id !== version?.id) addLabel(words.versionLabel(v.name));

    const startDate = p.startDate ?? mapping.defaults.startDate ?? null;
    const dueDate = p.dueDate ?? mapping.defaults.dueDate ?? null;
    if (startDate && dueDate && startDate > dueDate) return { ok: false, code: 'START_AFTER_DUE' };

    let estimate: number | null = null;
    if (pctx.estimateUnit === 'POINTS' && p.storyPoints !== null && Number.isInteger(p.storyPoints) && p.storyPoints >= 0 && p.storyPoints <= 100) estimate = p.storyPoints;
    if (pctx.estimateUnit === 'HOURS' && p.originalEstimateSeconds !== null && p.originalEstimateSeconds >= 0) {
        const minutes = Math.round(p.originalEstimateSeconds / 60);
        if (minutes <= 60_000) estimate = minutes;
    }
    const [inUnit, other] = pctx.estimateUnit === 'POINTS' ? [p.storyPoints, p.originalEstimateSeconds] : [p.originalEstimateSeconds, p.storyPoints];
    const noEstimate = other !== null || (inUnit !== null && estimate === null);

    const loaded = pctx.fieldSets.get(typeId);
    const values: FieldValues = {
        description: descriptionDoc ? 'present' : description,
        assigneeId,
        priority,
        labelIds: labels,
        startDate,
        dueDate,
        estimate,
        cycleId: cycleSprint ? `sprint:${cycleSprint.id}` : null,
        milestoneId: version ? `version:${version.id}` : null,
        customFields: {},
    };
    let kept = values;
    let skipped: readonly string[] = [];
    if (loaded) {
        try {
            ({ values: kept, skipped } = checkCreate(loaded, values, { open: !isClosedCategory(state.category), projected: () => true }));
        } catch (err) {
            if (err instanceof AppError && (err.details as { reason?: string } | undefined)?.reason === 'FIELD_SET_UNMET') return { ok: false, code: 'FIELD_SET_UNMET' };
            return { ok: false, code: 'VALUE_INVALID' };
        }
    }
    const descriptionKept = kept.description !== null && kept.description !== undefined;
    const closed = isClosedCategory(state.category);
    const created = p.created ? new Date(p.created) : null;
    const item: Omit<PlannedItem, 'contentHash'> = {
        title,
        description: descriptionKept && !descriptionDoc ? description : null,
        descriptionDoc: descriptionKept ? descriptionDoc : null,
        typeId,
        stateId,
        category: state.category,
        priority: (kept.priority as ImportPriority | null | undefined) ?? 'NONE',
        assigneeId: (kept.assigneeId as string | null | undefined) ?? null,
        labels: kept.labelIds ? labels : [],
        startDate: (kept.startDate as string | null | undefined) ?? null,
        dueDate: (kept.dueDate as string | null | undefined) ?? null,
        estimate: kept.estimate ?? null,
        createdAt: created,
        completedAt: closed && p.resolved ? new Date(p.resolved) : null,
        startedAt: state.category === 'STARTED' && p.statusChanged ? new Date(p.statusChanged) : null,
        customFields: {},
        comments: plannedComments(p, words, pctx.people),
        cycleRef: kept.cycleId ? (cycleSprint?.id ?? null) : null,
        milestoneRef: kept.milestoneId ? (version?.id ?? null) : null,
        changes: plannedChanges(p, words, pctx.people),
        leftOut: { estimate: noEstimate, hidden: hiddenValues(skipped, values, mapping.defaults) },
    };
    return { ok: true, item: { ...item, contentHash: issueItemHash(item, item.descriptionDoc) } };
}

function sanitiseTitle(summary: string): string {
    return summary.trim().replace(/\s+/g, ' ');
}

/**
 * The relations an issue's links plan (decision 726): Blocks and Relates by
 * the mapping, and the ids of the links not imported. A link appears on both
 * of its issues, so the caller keeps each once by its id.
 */
export function issueRelationsOf(p: StagedIssue, mapping: IssueMapping): { relations: StagedRelation[]; ignored: string[] } {
    const out: StagedRelation[] = [];
    const ignored: string[] = [];
    for (const l of p.links) {
        const target = mapping.links[l.typeId] ?? 'ignore';
        if (target === 'ignore') {
            ignored.push(l.id);
            continue;
        }
        out.push({ kind: 'relation', v: 1, linkId: l.id, type: target, fromIssueId: l.fromIssueId, toIssueId: l.toIssueId, ...(l.fromKey ? { fromKey: l.fromKey } : {}), ...(l.toKey ? { toKey: l.toKey } : {}) });
    }
    return { relations: out, ignored };
}

export function issueAttachmentsOf(p: StagedIssue): StagedAttachment[] {
    return p.attachments.map((a) => ({ kind: 'attachment', v: 1, attachmentId: a.id, issueId: p.issueId, fileName: a.filename, size: a.size, mimeType: a.mimeType, ...(a.url ? { url: a.url } : {}), ...(a.unavailable ? { unavailable: a.unavailable } : {}) }));
}

/** Whether `edges` (in order) close a blocks cycle when `edge` is added (a reachability walk, bounded by the edges). */
export function closesBlocksCycle(edges: ReadonlyMap<string, readonly string[]>, from: string, to: string): boolean {
    if (from === to) return true;
    // Adding from → to closes a cycle when `to` already reaches `from`.
    const seen = new Set<string>([to]);
    const stack = [to];
    while (stack.length > 0) {
        const n = stack.pop()!;
        for (const next of edges.get(n) ?? []) {
            if (next === from) return true;
            if (!seen.has(next)) {
                seen.add(next);
                stack.push(next);
            }
        }
    }
    return false;
}
