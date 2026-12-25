/**
 * Linear as a source of the shared import run (Islestone module A40a; Islestone's
 * sub-phase 5.5c as its owner decisions 727, 730 and 736 describe it, never built
 * there): a page is twenty issues of the team with everything they hold, and the
 * size of each file their text names, which Linear's API does not say. The run
 * itself is `import-issue-run.ts`'s.
 */
import { downloadLinearFile, linearFileSize, readLinearIssues, type LinearConnection } from '@/app-layer/integrations/providers/pm-import/linear';
import { internal } from '@/lib/errors/types';

import type { IssuePage, IssueSource } from './import-issue-run';
import { LINEAR_WORDS, linearFilesOf, stagedLinearIssueOf } from './import-linear-plan';
import { linearConnectionOf } from './import-source';
import type { IssueScope, LinearScope } from './work-import';

function linearScopeOf(scope: IssueScope): LinearScope {
    if (scope.kind !== 'linear') throw internal('Not a Linear import');
    return scope;
}

/** A page of issues, as staged. */
async function readPage(conn: LinearConnection, any: IssueScope, pageToken: string | null): Promise<IssuePage> {
    const { catalogue } = linearScopeOf(any);
    const page = await readLinearIssues(conn, catalogue.team.id, pageToken);
    const sizes = new Map<string, number | null>();
    for (const url of new Set(page.issues.flatMap((i) => linearFilesOf(i).map((f) => f.url)))) {
        // guardrail-allow: n+1 — one request per file the page's issues name: nothing else says how large it is.
        sizes.set(url, await linearFileSize(conn, url));
    }
    const sum = (count: (i: (typeof page.issues)[number]) => number) => page.issues.reduce((n, i) => n + count(i), 0);
    return {
        staged: page.issues.map((i) => stagedLinearIssueOf(i, catalogue, sizes)),
        next: page.next,
        counted: { reactions: sum((i) => i.reactions.length), links: sum((i) => i.links), commentsBeyond: sum((i) => i.commentsBeyond), trashed: page.trashed },
    };
}

export const LINEAR_SOURCE: IssueSource<LinearConnection> = {
    kind: 'LINEAR',
    label: 'Linear',
    words: LINEAR_WORDS,
    connectionOf: linearConnectionOf,
    readPage,
    notImported: (scope) => ({
        comments: scope.stage?.commentsBeyond ?? 0,
        reactions: scope.stage?.reactions ?? 0,
        external: scope.stage?.links ?? 0,
        trashed: scope.stage?.trashed ?? 0,
        initiatives: linearScopeOf(scope).catalogue.initiatives ?? 0,
    }),
    download: (conn, file, target, maxBytes) => {
        if (!file.url) throw internal('A staged file has no address');
        return downloadLinearFile(conn, file.url, target, maxBytes);
    },
};
