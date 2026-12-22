/**
 * The Jira import's staged shapes and plan, pure (Islestone module A39d;
 * Islestone's `usecases/import/jira-plan.ts`, sub-phase 5.5b, same licensor; its
 * owner decisions 726, 728 to 731 and 738). A Jira issue as read becomes one
 * staged row (`JiraStagedIssue`, stored encrypted), and the dry run and the
 * import both plan it here, so the import writes what the dry run counted. Its
 * links and attachments become staged rows of their own after the items.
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
 *   - Comments are item text from Jira's document, each with its author and
 *     time; changes become imported changes of a created item.
 *   - Worklogs and votes are counted, never imported.
 *
 * No database, clock or environment.
 */
import { createHash } from 'node:crypto';

import { readSprints, type JiraComment, type JiraHistory, type JiraIssue } from '@/app-layer/integrations/providers/pm-import/jira';
import { AppError } from '@/lib/errors/types';
import { adfPlainText, adfToItemText } from '@/lib/pm/import/adf';
import { foldValue, readPriority, type ImportPriority } from '@/lib/pm/import/csv-mapping';
import type { JiraCatalogue, JiraLinkTarget, JiraMapping } from '@/lib/pm/import/jira-mapping';
import { isClosedCategory, type FieldValues } from '@/lib/pm/work-items/field-sets';

import { checkCreate } from './field-set';
import { CSV_ROW_REFUSALS, IMPORT_TITLE_MAX, plannedItemHash, type CsvPlanContext, type CsvRowIdentity, type CsvRowPlan, type PlannedChange, type PlannedComment, type PlannedItem, type SourcePeople } from './import-csv-plan';

/** A label's name, at most (the label's own bound). */
const LABEL_MAX = 50;

export interface JiraPerson {
    accountId: string;
    name: string;
    /** Only when Jira shows it (profile visibility often hides it). */
    email: string | null;
}

export interface JiraStagedSprint {
    id: string;
    name: string;
    state: string;
    startDate: string | null;
    endDate: string | null;
}

/** One Jira issue as the import keeps it (the staged row's payload). */
export interface JiraStagedIssue {
    kind: 'issue';
    v: 1;
    issueId: string;
    key: string;
    summary: string;
    /** The ADF document as read, or null. */
    description: unknown;
    typeId: string | null;
    statusId: string | null;
    statusCategory: string | null;
    priority: string | null;
    assignee: JiraPerson | null;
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
    sprints: JiraStagedSprint[];
    comments: Array<{ id: string; author: JiraPerson | null; created: string | null; body: unknown }>;
    /** Comments Jira holds past the import's bound (counted, not imported). */
    commentsBeyond: number;
    changes: Array<{ id: string; author: JiraPerson | null; created: string; items: Array<{ field: string; from: string | null; to: string | null }> }>;
    /** Links, read as "from blocks to" whatever side Jira gave them on. */
    links: Array<{ id: string; typeId: string; fromIssueId: string; toIssueId: string }>;
    attachments: Array<{ id: string; filename: string; size: number; mimeType: string | null }>;
    worklogs: number;
    votes: number;
}

export interface JiraStagedRelation {
    kind: 'relation';
    v: 1;
    linkId: string;
    type: Exclude<JiraLinkTarget, 'ignore'>;
    fromIssueId: string;
    toIssueId: string;
}

export interface JiraStagedAttachment {
    kind: 'attachment';
    v: 1;
    attachmentId: string;
    issueId: string;
    fileName: string;
    size: number;
    mimeType: string | null;
}

export type JiraStagedPayload = JiraStagedIssue | JiraStagedRelation | JiraStagedAttachment;

/** The codes a Jira dry run plans as refusals: an issue's as a row's, a link's and an attachment's. */
export const JIRA_REFUSAL_CODES = [
    ...CSV_ROW_REFUSALS,
    'LINK_OUTSIDE_IMPORT',
    'LINK_END_NOT_IMPORTED',
    'WOULD_CYCLE',
    'ITEM_NOT_IMPORTED',
    'ATTACHMENTS_OFF',
    'FILE_EMPTY',
    'FILE_TOO_LARGE',
    'FILE_LIMIT_REACHED',
    'ATTACHMENTS_FULL',
] as const;

/** What a staged row is called on the import's page: the issue's key and summary, a link, a file's name. */
export function jiraStagedTitle(p: JiraStagedPayload): string {
    if (p.kind === 'issue') return `${p.key} ${p.summary}`.slice(0, 200);
    if (p.kind === 'relation') return `${p.type === 'BLOCKS' ? 'Blocks' : 'Relates'}: ${p.fromIssueId} → ${p.toIssueId}`.slice(0, 200);
    return p.fileName.slice(0, 200);
}

function personOf(u: { accountId?: string; displayName?: string; emailAddress?: string } | null | undefined): JiraPerson | null {
    if (!u || !u.accountId) return null;
    const email = u.emailAddress && u.emailAddress.includes('@') ? u.emailAddress.trim().slice(0, 320) : null;
    return { accountId: u.accountId, name: (u.displayName ?? '').trim().slice(0, 200) || u.accountId, email };
}

function day(raw: unknown): string | null {
    return typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : null;
}

function instant(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    const t = new Date(raw);
    return Number.isNaN(t.getTime()) ? null : t.toISOString();
}

function num(raw: unknown): number | null {
    return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
}

/** An issue as read, its comments and its changelog, as the staged payload. */
export function stagedIssueOf(
    issue: JiraIssue,
    fields: JiraCatalogue['fields'],
    comments: { comments: JiraComment[]; total: number },
    histories: readonly JiraHistory[],
): JiraStagedIssue {
    const f = issue.fields;
    const links: JiraStagedIssue['links'] = [];
    for (const l of f.issuelinks ?? []) {
        if (l.outwardIssue) links.push({ id: l.id, typeId: l.type.id, fromIssueId: issue.id, toIssueId: l.outwardIssue.id });
        else if (l.inwardIssue) links.push({ id: l.id, typeId: l.type.id, fromIssueId: l.inwardIssue.id, toIssueId: issue.id });
    }
    const extra = (id: string | null) => (id ? (f as Record<string, unknown>)[id] : undefined);
    return {
        kind: 'issue',
        v: 1,
        issueId: issue.id,
        key: issue.key,
        summary: f.summary ?? '',
        description: f.description ?? null,
        typeId: f.issuetype?.id ?? null,
        statusId: f.status?.id ?? null,
        statusCategory: f.status?.statusCategory?.key ?? null,
        priority: f.priority?.name ?? null,
        assignee: personOf(f.assignee),
        labels: (f.labels ?? []).slice(0, 200),
        components: (f.components ?? []).map((c) => c.name).slice(0, 200),
        versions: (f.fixVersions ?? []).slice(0, 200).map((v) => ({ id: v.id, name: v.name, releaseDate: day(v.releaseDate) })),
        parentId: f.parent?.id ?? null,
        dueDate: day(f.duedate),
        startDate: day(extra(fields.startDate)),
        created: instant(f.created),
        resolved: instant(f.resolutiondate),
        statusChanged: instant(f.statuscategorychangedate),
        storyPoints: num(extra(fields.storyPoints)),
        originalEstimateSeconds: num(f.timeoriginalestimate),
        sprints: readSprints(extra(fields.sprint)).map((s) => ({
            id: String(s.id),
            name: (s.name ?? '').slice(0, 200),
            state: (s.state ?? '').toLowerCase(),
            startDate: day(s.startDate),
            endDate: day(s.endDate),
        })),
        comments: comments.comments.map((c) => ({ id: c.id, author: personOf(c.author), created: instant(c.created), body: c.body ?? null })),
        commentsBeyond: Math.max(0, comments.total - comments.comments.length),
        changes: histories.map((h) => ({
            id: h.id,
            author: personOf(h.author),
            created: instant(h.created) ?? new Date(0).toISOString(),
            items: h.items.map((i) => ({ field: i.field.slice(0, 200), from: i.from?.slice(0, 1_000) ?? null, to: i.to?.slice(0, 1_000) ?? null })),
        })),
        links,
        attachments: (f.attachment ?? []).map((a) => ({ id: a.id, filename: a.filename.slice(0, 255), size: a.size, mimeType: a.mimeType ?? null })),
        worklogs: f.worklog?.total ?? 0,
        votes: f.votes?.votes ?? 0,
    };
}

// ─── Identity and people ───────────────────────────────────────────────────

const KEY = /^([A-Z][A-Z0-9_]{0,63})-([1-9]\d{0,8})$/;

/** The issue's identity: its id, named also by its key; a parent named by its id. */
export function jiraIdentity(p: JiraStagedIssue): CsvRowIdentity {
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

/** A Jira person's id in the import's people (decision 728). */
export function jiraPersonId(accountId: string): string {
    return `jira:${accountId}`.slice(0, 200);
}

/** The people an issue names: its assignee and its comments' authors (decision 728). */
export function jiraPeople(p: JiraStagedIssue): Array<{ id: string; written: string; email: string | null }> {
    const out: Array<{ id: string; written: string; email: string | null }> = [];
    if (p.assignee) out.push({ id: jiraPersonId(p.assignee.accountId), written: p.assignee.name, email: p.assignee.email });
    for (const c of p.comments) if (c.author) out.push({ id: jiraPersonId(c.author.accountId), written: c.author.name, email: c.author.email });
    return out;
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
    sprints: readonly JiraStagedSprint[],
    teamCycles: ReadonlyArray<{ startsOn: string; endsOn: string }>,
    today: string,
    maxDays: number,
): PlannedCycle[] {
    const byId = new Map<string, JiraStagedSprint>();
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
function firstVersion(p: JiraStagedIssue): JiraStagedIssue['versions'][number] | null {
    const sorted = [...p.versions].sort((a, b) => (a.releaseDate ?? '9999').localeCompare(b.releaseDate ?? '9999') || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    return sorted[0] ?? null;
}

// ─── The plan ──────────────────────────────────────────────────────────────

export interface JiraPlanContext extends CsvPlanContext {
    /** The sprints that become cycles (by sprint id). */
    cycleSprints: ReadonlySet<string>;
    /** The chosen Jira project's key: an issue a JQL filter brought from another project is refused `OUTSIDE_PROJECT`. */
    projectKey: string | null;
}

function labelName(prefix: string, name: string): string {
    return `${prefix}${name}`.replace(/\s+/g, ' ').trim().slice(0, LABEL_MAX);
}

/** The comment's identity, its text and its document. */
function plannedComments(p: JiraStagedIssue, people: SourcePeople): PlannedComment[] {
    const out: PlannedComment[] = [];
    for (const c of p.comments) {
        const converted = adfToItemText(c.body);
        const text = typeof c.body === 'string' ? c.body : adfPlainText(c.body, 30_000);
        if (!converted.document && !text.trim()) continue;
        out.push({
            sourceEntityId: `comment:${c.id}`.slice(0, 512),
            text,
            doc: converted.document,
            authorName: c.author?.name ?? null,
            authorUserId: c.author ? (people.get(jiraPersonId(c.author.accountId)) ?? null) : null,
            at: c.created ? new Date(c.created) : null,
        });
    }
    return out;
}

function plannedChanges(p: JiraStagedIssue, people: SourcePeople): PlannedChange[] {
    const out: PlannedChange[] = [];
    for (const h of p.changes) {
        const at = new Date(h.created);
        for (const i of h.items) {
            out.push({ at, who: h.author?.name ?? null, whoUserId: h.author ? (people.get(jiraPersonId(h.author.accountId)) ?? null) : null, field: i.field, from: i.from, to: i.to });
        }
    }
    return out;
}

/** The hash an import again compares (decision 732's fields: title, description, priority, dates). */
function jiraItemHash(item: Pick<PlannedItem, 'title' | 'priority' | 'startDate' | 'dueDate'>, descriptionDoc: unknown): string {
    return plannedItemHash({ ...item, description: descriptionDoc ? createHash('sha256').update(JSON.stringify(descriptionDoc)).digest('hex') : null });
}

/**
 * One issue's plan: refused with the first code that applies, else the
 * create's values. An open item missing a field its type requires, after
 * the mapping's defaults, is `FIELD_SET_UNMET` (decision 738).
 */
export function planJiraIssue(p: JiraStagedIssue, mapping: JiraMapping, pctx: JiraPlanContext): CsvRowPlan {
    if (pctx.projectKey && !p.key.startsWith(`${pctx.projectKey}-`)) return { ok: false, code: 'OUTSIDE_PROJECT' };
    const title = sanitiseTitle(p.summary);
    if (!title) return { ok: false, code: 'TITLE_MISSING' };
    if (title.length > IMPORT_TITLE_MAX) return { ok: false, code: 'TITLE_TOO_LONG' };

    const converted = adfToItemText(p.description);
    const descriptionDoc = converted.document;
    const description = descriptionDoc ? null : (mapping.defaults.description ?? null);

    const typeId = (p.typeId && mapping.types[p.typeId]) || mapping.defaultTypeId;
    if (!pctx.typeIds.has(typeId)) return { ok: false, code: 'VALUE_INVALID' };
    const stateId = (p.statusId && mapping.statuses[p.statusId]) || pctx.defaultStateId;
    const state = stateId ? pctx.states.get(stateId) : undefined;
    if (!stateId || !state) return { ok: false, code: 'VALUE_INVALID' };

    const priority: ImportPriority = p.priority ? readPriority(p.priority, mapping.priorities) : (mapping.defaults.priority ?? 'NONE');
    const assigneeId = p.assignee ? (pctx.people.get(jiraPersonId(p.assignee.accountId)) ?? null) : (mapping.defaults.assigneeId ?? null);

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
    for (const s of p.sprints) if (s.id !== cycleSprint?.id) addLabel(labelName('Sprint: ', s.name || s.id));
    for (const v of p.versions) if (v.id !== version?.id) addLabel(labelName('Version: ', v.name));

    const startDate = p.startDate ?? mapping.defaults.startDate ?? null;
    const dueDate = p.dueDate ?? mapping.defaults.dueDate ?? null;
    if (startDate && dueDate && startDate > dueDate) return { ok: false, code: 'START_AFTER_DUE' };

    let estimate: number | null = null;
    if (pctx.estimateUnit === 'POINTS' && p.storyPoints !== null && Number.isInteger(p.storyPoints) && p.storyPoints >= 0 && p.storyPoints <= 100) estimate = p.storyPoints;
    if (pctx.estimateUnit === 'HOURS' && p.originalEstimateSeconds !== null && p.originalEstimateSeconds >= 0) {
        const minutes = Math.round(p.originalEstimateSeconds / 60);
        if (minutes <= 60_000) estimate = minutes;
    }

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
    if (loaded) {
        try {
            kept = checkCreate(loaded, values, { open: !isClosedCategory(state.category), projected: () => true }).values;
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
        comments: plannedComments(p, pctx.people),
        cycleRef: kept.cycleId ? (cycleSprint?.id ?? null) : null,
        milestoneRef: kept.milestoneId ? (version?.id ?? null) : null,
        changes: plannedChanges(p, pctx.people),
    };
    return { ok: true, item: { ...item, contentHash: jiraItemHash(item, item.descriptionDoc) } };
}

function sanitiseTitle(summary: string): string {
    return summary.trim().replace(/\s+/g, ' ');
}

/**
 * The relations an issue's links plan (decision 726): Blocks and Relates by
 * the mapping, and the ids of the links not imported. A link appears on both
 * of its issues, so the caller keeps each once by its id.
 */
export function jiraRelationsOf(p: JiraStagedIssue, mapping: JiraMapping): { relations: JiraStagedRelation[]; ignored: string[] } {
    const out: JiraStagedRelation[] = [];
    const ignored: string[] = [];
    for (const l of p.links) {
        const target = mapping.links[l.typeId] ?? 'ignore';
        if (target === 'ignore') {
            ignored.push(l.id);
            continue;
        }
        out.push({ kind: 'relation', v: 1, linkId: l.id, type: target, fromIssueId: l.fromIssueId, toIssueId: l.toIssueId });
    }
    return { relations: out, ignored };
}

export function jiraAttachmentsOf(p: JiraStagedIssue): JiraStagedAttachment[] {
    return p.attachments.map((a) => ({ kind: 'attachment', v: 1, attachmentId: a.id, issueId: p.issueId, fileName: a.filename, size: a.size, mimeType: a.mimeType }));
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
