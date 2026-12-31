/**
 * A Linear issue as the import stages it, and Linear's words in the shared plan,
 * pure (Islestone module A40a; Islestone's sub-phase 5.5c as its owner decisions
 * 727 to 731, 736 and 737 describe it, never built there). The staged shape and
 * the plan are `import-issue-plan.ts`'s, which Jira shares.
 *
 *   - Its cycle is the shared plan's sprint: one the workspace still can hold
 *     becomes a cycle, any other the label "Cycle: …" (an unnamed one "Cycle 12").
 *     A cycle's days are the team's own, and it ends the day before the next one
 *     begins.
 *   - Its project is its milestone, by the project's target date; its project
 *     milestone the label "Milestone: …"; a label in a group "Group: label".
 *   - `blocks` and the other relation types are links by their type's name.
 *   - Descriptions and comments are Linear's Markdown (`markdown.ts`), a comment on
 *     a passage under that passage as a quote. The files they name at Linear are
 *     the item's attachments.
 *   - Its history is imported changes, and so are the keys it had before.
 *   - An integration that commented is a name, never one of the people to match.
 *
 * No database, clock or environment.
 */
import { createHash } from 'node:crypto';

import { isKnownTimeZone, todayIn } from '@/app-layer/domain/pm/schedule/calendar';
import { isLinearFile, type LinearHistory, type LinearIssue, type LinearUser } from '@/app-layer/integrations/providers/pm-import/linear';
import { LINEAR_PRIORITY_WORDS } from '@/lib/pm/import/linear-mapping';
import { markdownToItemText } from '@/lib/pm/import/markdown';

import { dayOf, instantOf, type IssuePerson, type IssueWords, type StagedIssue } from './import-issue-plan';

/** An unnamed cycle's name is its number's, which needs no "Cycle: " before it. */
const NUMBERED_CYCLE = /^Cycle \d+$/;

export const LINEAR_WORDS: IssueWords = {
    person: 'linear:',
    cycleLabel: (name) => (NUMBERED_CYCLE.test(name) ? name : `Cycle: ${name}`),
    versionLabel: (name) => `Project: ${name}`,
    toItemText: (body) => markdownToItemText(body, isLinearFile),
    plainText: (body, max) => (typeof body === 'string' ? body.slice(0, max) : ''),
};

/** Someone who wrote in Linear: a member, else an integration or a person outside, who are names only. */
function personOf(user: LinearUser | null | undefined, ...others: Array<{ name?: string | null } | null | undefined>): IssuePerson | null {
    if (user) {
        const email = !user.app && user.email.includes('@') ? user.email.trim().slice(0, 320) : null;
        return { accountId: user.app ? null : user.id, name: user.name.trim().slice(0, 200) || user.id, email };
    }
    const name = others.map((o) => o?.name?.trim()).find(Boolean);
    return name ? { accountId: null, name: name.slice(0, 200), email: null } : null;
}

/** The calendar day of an instant in the team's time zone; UTC's for a zone this runtime does not know. */
function dayIn(raw: string, timeZone: string, shiftMs = 0): string | null {
    const at = Date.parse(raw) + shiftMs;
    if (Number.isNaN(at)) return null;
    return new Date(todayIn(isKnownTimeZone(timeZone) ? timeZone : 'UTC', at) * 86_400_000).toISOString().slice(0, 10);
}

const cycleName = (c: { number: number; name?: string | null }): string => c.name?.trim().slice(0, 200) || `Cycle ${c.number}`;

/** The files of Linear's own a text names, each once, by the name the text gives it. */
export function linearFilesIn(texts: readonly string[]): Array<{ url: string; name: string }> {
    const found = new Map<string, string>();
    for (const text of texts) {
        for (const m of text.matchAll(/\[([^\[\]\n]{0,300})\]\(<?(https:\/\/uploads\.linear\.app\/[^\s()<>]{1,1500})/g)) found.set(m[2]!, found.get(m[2]!) || m[1]!.trim());
        for (const m of text.matchAll(/https:\/\/uploads\.linear\.app\/[^\s()<>\]"'`]{1,1500}/g)) if (!found.has(m[0])) found.set(m[0], '');
    }
    return [...found].map(([url, name]) => ({ url, name: (name.startsWith('http') ? '' : name).replace(/[\\/\u0000-\u001f]/g, ' ').trim().slice(0, 255) || 'file' }));
}

const priorityWord = (n: number | null | undefined): string | null => (n === null || n === undefined ? null : (LINEAR_PRIORITY_WORDS[n] ?? 'none'));

/** One entry of an issue's history as the changes it records: field by field, from what to what. */
function changesOf(h: LinearHistory): StagedIssue['changes'][number]['items'] {
    const cut = (v: string | number | null | undefined): string | null => (v === null || v === undefined || v === '' ? null : String(v).slice(0, 1_000));
    const names = (labels: ReadonlyArray<{ name: string }> | null | undefined) => (labels ?? []).map((l) => l.name).join(', ');
    const rows: Array<[string, string | number | null | undefined, string | number | null | undefined]> = [
        ['status', h.fromState?.name, h.toState?.name],
        ['assignee', h.fromAssignee?.name, h.toAssignee?.name],
        ['priority', priorityWord(h.fromPriority), priorityWord(h.toPriority)],
        ['estimate', h.fromEstimate, h.toEstimate],
        ['due date', dayOf(h.fromDueDate), dayOf(h.toDueDate)],
        ['title', h.fromTitle, h.toTitle],
        ['cycle', h.fromCycle && cycleName(h.fromCycle), h.toCycle && cycleName(h.toCycle)],
        ['project', h.fromProject?.name, h.toProject?.name],
        ['milestone', h.fromProjectMilestone?.name, h.toProjectMilestone?.name],
        ['parent', h.fromParent?.identifier, h.toParent?.identifier],
        ['team', h.fromTeam?.name, h.toTeam?.name],
        ['labels', names(h.removedLabels), names(h.addedLabels)],
    ];
    const items = rows.map(([field, from, to]) => ({ field, from: cut(from), to: cut(to) })).filter((i) => i.from !== null || i.to !== null);
    if (h.updatedDescription) items.push({ field: 'description', from: null, to: null });
    if (h.archived) items.push({ field: 'archived', from: null, to: null });
    return items;
}

/** A comment's text: under the passage it is about, when it is about one. */
function commentBody(c: { body: string; quotedText?: string | null }): string {
    const quoted = c.quotedText?.trim();
    return quoted ? `${quoted.split('\n').map((l) => `> ${l}`).join('\n')}\n\n${c.body}` : c.body;
}

const byTime = <T extends { createdAt: string }>(rows: readonly T[]): T[] => [...rows].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));

/** An issue as read, with the sizes of its files (null: Linear did not give the file), as the staged payload. */
export function stagedLinearIssueOf(issue: LinearIssue, team: { timeZone: string }, sizes: ReadonlyMap<string, number | null>): StagedIssue {
    const { cycle, project } = issue;
    const created = instantOf(issue.createdAt);
    const changes: StagedIssue['changes'] = byTime(issue.history).flatMap((h) => {
        const items = changesOf(h);
        return items.length > 0 ? [{ id: h.id, author: personOf(h.actor, h.botActor), created: instantOf(h.createdAt) ?? new Date(0).toISOString(), items }] : [];
    });
    if (issue.previousIdentifiers.length > 0) {
        const at = instantOf(issue.addedToTeamAt) ?? created ?? new Date(0).toISOString();
        changes.push({ id: `keys:${issue.id}`, author: null, created: at, items: [{ field: 'key', from: issue.previousIdentifiers.join(', ').slice(0, 1_000), to: issue.identifier }] });
        changes.sort((a, b) => (a.created < b.created ? -1 : a.created > b.created ? 1 : 0));
    }
    return {
        kind: 'issue',
        v: 1,
        issueId: issue.id,
        key: issue.identifier,
        summary: issue.title,
        description: issue.description ?? null,
        typeId: null,
        statusId: issue.state.id,
        statusCategory: null,
        priority: LINEAR_PRIORITY_WORDS[issue.priority] ?? null,
        assignee: personOf(issue.assignee),
        labels: [
            ...issue.labels.map((l) => (l.parent ? `${l.parent.name}: ${l.name}` : l.name)),
            ...(issue.projectMilestone ? [`Milestone: ${issue.projectMilestone.name}`] : []),
        ],
        components: [],
        versions: project ? [{ id: project.id, name: project.name, releaseDate: dayOf(project.targetDate) }] : [],
        parentId: issue.parent?.id ?? null,
        dueDate: dayOf(issue.dueDate),
        startDate: null,
        created,
        resolved: instantOf(issue.completedAt) ?? instantOf(issue.canceledAt),
        statusChanged: instantOf(issue.startedAt),
        storyPoints: issue.estimate ?? null,
        originalEstimateSeconds: null,
        // The team's cycles follow each other without a gap: each ends the instant the next begins.
        sprints: cycle ? [{ id: cycle.id, name: cycleName(cycle), state: '', startDate: dayIn(cycle.startsAt, team.timeZone), endDate: dayIn(cycle.endsAt, team.timeZone, -1) }] : [],
        comments: byTime(issue.comments).map((c) => ({ id: c.id, author: personOf(c.user, c.externalUser, c.botActor), created: instantOf(c.createdAt), body: commentBody(c) })),
        commentsBeyond: issue.commentsBeyond,
        changes,
        links: [
            ...issue.relations.map((r) => ({ id: r.id, typeId: r.type, fromIssueId: issue.id, toIssueId: r.relatedIssue.id, fromKey: issue.identifier, toKey: r.relatedIssue.identifier })),
            ...issue.inverseRelations.map((r) => ({ id: r.id, typeId: r.type, fromIssueId: r.issue.id, toIssueId: issue.id, fromKey: r.issue.identifier, toKey: issue.identifier })),
        ],
        attachments: linearFilesOf(issue).map(({ url, name }) => {
            const size = sizes.get(url) ?? null;
            // The file has no id of its own: its address, on this issue.
            const id = `${issue.id}:${createHash('sha256').update(url).digest('hex').slice(0, 32)}`;
            return { id, filename: name, size: size ?? 0, mimeType: null, url, ...(size === null ? { unavailable: true as const } : {}) };
        }),
    };
}

/** The files an issue's description and comments name. */
export const linearFilesOf = (issue: Pick<LinearIssue, 'description' | 'comments'>) => linearFilesIn([issue.description ?? '', ...issue.comments.map((c) => c.body)]);
