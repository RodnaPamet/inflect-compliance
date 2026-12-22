/**
 * What an import's chain shares between its sources, and how a Jira import's
 * failures become codes, pure (Islestone module A39d; Islestone's
 * `usecases/import/import-run.ts` and `jira-run.ts`, sub-phases 5.5a and 5.5b,
 * same licensor; its owner decision 732). The chains themselves run in
 * `tests/integration/pm-import-csv.test.ts` and `pm-import-jira.test.ts`.
 */
import { IntegrationAuthError, IntegrationRateLimitedError } from '@/app-layer/integrations/http-resilience';
import { JiraScopeTooLargeError, JiraUnreadableError } from '@/app-layer/integrations/providers/pm-import/jira';
import { ImportDownloadTooLargeError, ImportEgressRefusedError, ImportSourceHttpError, ImportSourceUnreachableError } from '@/app-layer/integrations/providers/pm-import/provider-http';
import { ImportStopped, itemOutcome } from '@/app-layer/usecases/pm/import-chain';
import { jiraFailureOf } from '@/app-layer/usecases/pm/import-jira-run';
import { isImportCode } from '@/lib/pm/import/codes';

describe('what an import does with an item its source holds again', () => {
    const plan = { contentHash: 'new' } as never;
    const entity = (over: Record<string, unknown> = {}) => ({ recordId: 'i1', contentHash: 'old', importedVersion: 3, undoneAt: null, ...over }) as never;
    const state = (over: Record<string, unknown> = {}) => ({ id: 'i1', version: 3, deletedAt: null, deletionId: null, ...over }) as never;

    it('creates a new one, updates what nobody edited, keeps what somebody did and leaves the unchanged', () => {
        expect([
            itemOutcome(undefined, undefined, plan),
            itemOutcome(entity(), state(), plan),
            itemOutcome(entity(), state({ version: 4 }), plan),
            itemOutcome(entity({ contentHash: 'new' }), state({ version: 9 }), plan),
        ]).toEqual(['CREATED', 'UPDATED', 'KEPT_EDITED', 'UNCHANGED']);
    });

    it('restores what an undo deleted, and never what a person deleted or a purge took', () => {
        const at = new Date();
        expect([
            itemOutcome(entity({ undoneAt: at }), state({ deletedAt: at, deletionId: 'd1' }), plan),
            itemOutcome(entity(), state({ deletedAt: at, deletionId: 'd1' }), plan),
            itemOutcome(entity({ undoneAt: at }), undefined, plan),
        ]).toEqual(['RESTORED', 'SKIPPED', 'SKIPPED']);
    });
});

describe("a Jira import's failures", () => {
    const failures = [
        new IntegrationAuthError(401, 'https://alpine-test.atlassian.net'),
        new IntegrationRateLimitedError('https://alpine-test.atlassian.net', null),
        new ImportEgressRefusedError('REDIRECT_REFUSED'),
        new ImportSourceUnreachableError(),
        new ImportSourceHttpError(503),
        new ImportSourceHttpError(404),
        new ImportSourceHttpError(400),
        new JiraUnreadableError('search'),
        new JiraScopeTooLargeError('versions', 1_001),
        new ImportDownloadTooLargeError(),
    ];

    it('each have a code, which the page has a sentence for', () => {
        const codes = failures.map(jiraFailureOf);
        expect(codes).toEqual(['SOURCE_REFUSED', 'SOURCE_RATE_LIMITED', 'SOURCE_EGRESS_REFUSED', 'SOURCE_UNREACHABLE', 'SOURCE_UNREACHABLE', 'SOURCE_NOT_FOUND', 'SOURCE_UNREADABLE', 'SOURCE_UNREADABLE', 'IMPORT_SCOPE_TOO_LARGE', 'FILE_TOO_LARGE']);
        expect(codes.filter((c) => !isImportCode(c!))).toEqual([]);
    });

    it("leave the chain's own stop and any other error to the chain", () => {
        expect([jiraFailureOf(new ImportStopped('SOURCE_REMOVED')), jiraFailureOf(new Error('boom'))]).toEqual([null, null]);
        expect(new ImportStopped('SOURCE_REMOVED').reason).toBe('SOURCE_REMOVED');
    });
});
