/**
 * Jira as a source of the shared import run (Islestone module A39d; Islestone's
 * `usecases/import/jira-run.ts`, sub-phase 5.5b, same licensor; its owner decisions
 * 726, 730 and 736): a page is at most 100 issues of the project, or of the
 * person's JQL filter as given, with their changelogs (bulk) and the comments the
 * search did not carry. The run itself is `import-issue-run.ts`'s.
 */
import {
    downloadJiraAttachment,
    holdsValue,
    jiraSearchFields,
    readAllJiraComments,
    readJiraChangelogs,
    searchJiraIssues,
    type JiraConnection,
    type JiraIssue,
} from '@/app-layer/integrations/providers/pm-import/jira';
import { AppError, internal } from '@/lib/errors/types';

import type { IssuePage, IssueSource } from './import-issue-run';
import { JIRA_WORDS, stagedIssueOf, type JiraStagedIssue } from './import-jira-plan';
import { jiraConnectionOf } from './import-source';
import type { IssueCounter, IssueScope, JiraScope } from './work-import';

export { importFailureOf as jiraFailureOf } from './import-issue-run';

function jiraScopeOf(scope: IssueScope): JiraScope {
    if (scope.kind !== 'jira') throw internal('Not a Jira import');
    return scope;
}

const sumOf = <T>(rows: readonly T[], count: (row: T) => number) => rows.reduce((n, r) => n + count(r), 0);

/**
 * A page of the search, with the custom fields the import leaves: their values are
 * counted and never kept (f4). Fields too full for one answer are read without,
 * and the page's issues are counted as not looked through.
 */
async function searchPage(conn: JiraConnection, scope: JiraScope, jql: string, pageToken: string | null): Promise<{ issues: JiraIssue[]; nextPageToken: string | null; looked: boolean }> {
    const fields = jiraSearchFields(scope.catalogue.fields);
    const custom = (scope.customFields ?? []).map((f) => f.id);
    try {
        return { ...(await searchJiraIssues(conn, jql, [...fields, ...custom], pageToken)), looked: scope.customFieldsBeyond !== true };
    } catch (err) {
        if (custom.length === 0 || !(err instanceof AppError && err.code === 'PAYLOAD_TOO_LARGE')) throw err;
        return { ...(await searchJiraIssues(conn, jql, fields, pageToken)), looked: false };
    }
}

/** A page of issues with their comments and changelogs, as staged. */
async function readPage(conn: JiraConnection, any: IssueScope, pageToken: string | null): Promise<IssuePage> {
    const scope = jiraScopeOf(any);
    const jql = scope.jql ?? `project = "${scope.catalogue.project.key}" ORDER BY key ASC`;
    const page = await searchPage(conn, scope, jql, pageToken);
    const changelogs = await readJiraChangelogs(conn, page.issues.map((i) => i.id));
    const staged: JiraStagedIssue[] = [];
    for (const issue of page.issues) {
        const embedded = issue.fields.comment ?? { comments: [], total: 0 };
        const total = embedded.total ?? embedded.comments.length;
        // guardrail-allow: n+1 — only an issue whose comments the search did not carry, read by its own pages.
        const comments = total <= embedded.comments.length ? { comments: embedded.comments, total } : await readAllJiraComments(conn, issue.id);
        staged.push(stagedIssueOf(issue, scope.catalogue.fields, comments, changelogs.get(issue.id) ?? []));
    }
    return {
        staged,
        // An empty page ends the walk, whatever token it carries.
        next: staged.length === 0 ? null : page.nextPageToken,
        counted: {
            worklogs: sumOf(staged, (s) => s.worklogs),
            votes: sumOf(staged, (s) => s.votes),
            commentsBeyond: sumOf(staged, (s) => s.commentsBeyond),
            reporters: sumOf(page.issues, (i) => (i.fields.reporter ? 1 : 0)),
            watchers: sumOf(page.issues, (i) => i.fields.watches?.watchCount ?? 0),
            affectedVersions: sumOf(page.issues, (i) => (holdsValue(i.fields.versions) ? 1 : 0)),
            environments: sumOf(page.issues, (i) => (holdsValue(i.fields.environment) ? 1 : 0)),
            customUnread: page.looked ? 0 : page.issues.length,
        },
        held: Object.fromEntries((scope.customFields ?? []).map((f) => [f.id, sumOf(page.issues, (i) => (holdsValue(i.fields[f.id]) ? 1 : 0))]).filter(([, n]) => n !== 0)),
    };
}

/** What Jira's dry run counts and the import leaves. An import checked before the later counts were read has none of them. */
const COUNTED = ['worklogs', 'votes', 'reporters', 'watchers', 'affectedVersions', 'environments', 'customUnread'] as const satisfies readonly IssueCounter[];

export const JIRA_SOURCE: IssueSource<JiraConnection> = {
    kind: 'JIRA',
    label: 'Jira',
    words: JIRA_WORDS,
    connectionOf: jiraConnectionOf,
    readPage,
    notImported: ({ stage }) => ({ ...Object.fromEntries(COUNTED.map((name) => [name, stage?.[name] ?? 0])), comments: stage?.commentsBeyond ?? 0 }),
    download: (conn, file, target, maxBytes) => downloadJiraAttachment(conn, file.attachmentId, target, maxBytes),
};
