/**
 * Jira as a source of the shared import run (Islestone module A39d; Islestone's
 * `usecases/import/jira-run.ts`, sub-phase 5.5b, same licensor; its owner decisions
 * 726, 730 and 736): a page is at most 100 issues of the project, or of the
 * person's JQL filter as given, with their changelogs (bulk) and the comments the
 * search did not carry. The run itself is `import-issue-run.ts`'s.
 */
import {
    downloadJiraAttachment,
    jiraSearchFields,
    readAllJiraComments,
    readJiraChangelogs,
    searchJiraIssues,
    type JiraConnection,
} from '@/app-layer/integrations/providers/pm-import/jira';
import { internal } from '@/lib/errors/types';

import type { IssuePage, IssueSource } from './import-issue-run';
import { JIRA_WORDS, stagedIssueOf, type JiraStagedIssue } from './import-jira-plan';
import { jiraConnectionOf } from './import-source';
import type { IssueScope, JiraScope } from './work-import';

export { importFailureOf as jiraFailureOf } from './import-issue-run';

function jiraScopeOf(scope: IssueScope): JiraScope {
    if (scope.kind !== 'jira') throw internal('Not a Jira import');
    return scope;
}

const sumOf = (staged: readonly JiraStagedIssue[], count: (issue: JiraStagedIssue) => number) => staged.reduce((n, s) => n + count(s), 0);

/** A page of issues with their comments and changelogs, as staged. */
async function readPage(conn: JiraConnection, any: IssueScope, pageToken: string | null): Promise<IssuePage> {
    const scope = jiraScopeOf(any);
    const jql = scope.jql ?? `project = "${scope.catalogue.project.key}" ORDER BY key ASC`;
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
    return {
        staged,
        // An empty page ends the walk, whatever token it carries.
        next: staged.length === 0 ? null : page.nextPageToken,
        counted: { worklogs: sumOf(staged, (s) => s.worklogs), votes: sumOf(staged, (s) => s.votes), commentsBeyond: sumOf(staged, (s) => s.commentsBeyond) },
    };
}

export const JIRA_SOURCE: IssueSource<JiraConnection> = {
    kind: 'JIRA',
    label: 'Jira',
    words: JIRA_WORDS,
    connectionOf: jiraConnectionOf,
    readPage,
    notImported: ({ stage }) => ({ worklogs: stage?.worklogs ?? 0, votes: stage?.votes ?? 0, comments: stage?.commentsBeyond ?? 0 }),
    download: (conn, file, target, maxBytes) => downloadJiraAttachment(conn, file.attachmentId, target, maxBytes),
};
