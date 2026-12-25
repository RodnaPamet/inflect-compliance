/**
 * A Jira issue as the import stages it, and Jira's words in the shared plan,
 * pure (Islestone module A39d; Islestone's `usecases/import/jira-plan.ts`,
 * sub-phase 5.5b, same licensor; its owner decisions 726, 728 to 731 and 738). The
 * staged shape and the plan are `import-issue-plan.ts`'s, which Linear shares.
 *
 *   - Descriptions and comments are Jira's documents (ADF), read by `adf.ts`.
 *   - A sprint that becomes no cycle is the label "Sprint: …", a fix version
 *     past the first "Version: …".
 *   - Worklogs and votes are counted, never imported.
 *
 * No database, clock or environment.
 */
import { readSprints, type JiraComment, type JiraHistory, type JiraIssue } from '@/app-layer/integrations/providers/pm-import/jira';
import { adfPlainText, adfToItemText } from '@/lib/pm/import/adf';
import type { JiraCatalogue, JiraMapping } from '@/lib/pm/import/jira-mapping';

import type { CsvRowPlan } from './import-csv-plan';
import {
    dayOf,
    instantOf,
    issuePeople,
    issuePersonId,
    numberOf,
    planIssue,
    type IssuePerson,
    type IssuePlanContext,
    type IssueWords,
    type StagedIssue,
} from './import-issue-plan';

export { chooseSprintCycles, closesBlocksCycle, issueAttachmentsOf as jiraAttachmentsOf, issueIdentity as jiraIdentity, issueRelationsOf as jiraRelationsOf } from './import-issue-plan';
export type { IssuePlanContext as JiraPlanContext } from './import-issue-plan';

/** One Jira issue as the import keeps it: the shared shape, and what is only counted. */
export interface JiraStagedIssue extends StagedIssue {
    worklogs: number;
    votes: number;
}

export const JIRA_WORDS: IssueWords = {
    person: 'jira:',
    cycleLabel: (name) => `Sprint: ${name}`,
    versionLabel: (name) => `Version: ${name}`,
    toItemText: adfToItemText,
    plainText: (body, max) => (typeof body === 'string' ? body : adfPlainText(body, max)),
};

/** A Jira person's id in the import's people (decision 728). */
export const jiraPersonId = (accountId: string): string => issuePersonId(JIRA_WORDS, { accountId, name: '', email: null })!;
export const jiraPeople = (p: StagedIssue) => issuePeople(JIRA_WORDS, p);
export const planJiraIssue = (p: StagedIssue, mapping: JiraMapping, pctx: IssuePlanContext): CsvRowPlan => planIssue(p, mapping, pctx, JIRA_WORDS);

function personOf(u: { accountId?: string; displayName?: string; emailAddress?: string } | null | undefined): IssuePerson | null {
    if (!u || !u.accountId) return null;
    const email = u.emailAddress && u.emailAddress.includes('@') ? u.emailAddress.trim().slice(0, 320) : null;
    return { accountId: u.accountId, name: (u.displayName ?? '').trim().slice(0, 200) || u.accountId, email };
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
        versions: (f.fixVersions ?? []).slice(0, 200).map((v) => ({ id: v.id, name: v.name, releaseDate: dayOf(v.releaseDate) })),
        parentId: f.parent?.id ?? null,
        dueDate: dayOf(f.duedate),
        startDate: dayOf(extra(fields.startDate)),
        created: instantOf(f.created),
        resolved: instantOf(f.resolutiondate),
        statusChanged: instantOf(f.statuscategorychangedate),
        storyPoints: numberOf(extra(fields.storyPoints)),
        originalEstimateSeconds: numberOf(f.timeoriginalestimate),
        sprints: readSprints(extra(fields.sprint)).map((s) => ({
            id: String(s.id),
            name: (s.name ?? '').slice(0, 200),
            state: (s.state ?? '').toLowerCase(),
            startDate: dayOf(s.startDate),
            endDate: dayOf(s.endDate),
        })),
        comments: comments.comments.map((c) => ({ id: c.id, author: personOf(c.author), created: instantOf(c.created), body: c.body ?? null })),
        commentsBeyond: Math.max(0, comments.total - comments.comments.length),
        changes: histories.map((h) => ({
            id: h.id,
            author: personOf(h.author),
            created: instantOf(h.created) ?? new Date(0).toISOString(),
            items: h.items.map((i) => ({ field: i.field.slice(0, 200), from: i.from?.slice(0, 1_000) ?? null, to: i.to?.slice(0, 1_000) ?? null })),
        })),
        links,
        attachments: (f.attachment ?? []).map((a) => ({ id: a.id, filename: a.filename.slice(0, 255), size: a.size, mimeType: a.mimeType ?? null })),
        worklogs: f.worklog?.total ?? 0,
        votes: f.votes?.votes ?? 0,
    };
}
