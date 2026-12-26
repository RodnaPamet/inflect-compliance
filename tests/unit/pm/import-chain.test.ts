/**
 * What an import's chain shares between its sources, and how a Jira import's
 * failures become codes, pure (Islestone module A39d; Islestone's
 * `usecases/import/import-run.ts` and `jira-run.ts`, sub-phases 5.5a and 5.5b,
 * same licensor; its owner decision 732; an import after an undo, f4). The chains
 * themselves run in `tests/integration/pm-import-csv.test.ts`,
 * `pm-import-afresh.test.ts` and `pm-import-jira.test.ts`.
 */
import { IntegrationAuthError, IntegrationRateLimitedError } from '@/app-layer/integrations/http-resilience';
import { JiraScopeTooLargeError, JiraUnreadableError } from '@/app-layer/integrations/providers/pm-import/jira';
import { ImportDownloadTooLargeError, ImportEgressRefusedError, ImportSourceHttpError, ImportSourceUnreachableError } from '@/app-layer/integrations/providers/pm-import/provider-http';
import { copyOf, ImportStopped, itemOutcome, NumberPlan } from '@/app-layer/usecases/pm/import-chain';
import { jiraFailureOf } from '@/app-layer/usecases/pm/import-jira-run';
import { isImportCode } from '@/lib/pm/import/codes';

describe('what an import does with an item its source holds again', () => {
    const plan = { contentHash: 'new' } as never;
    const entity = (over: Record<string, unknown> = {}) => ({ recordId: 'i1', contentHash: 'old', importedVersion: 3, undoneAt: null, ...over }) as never;
    const state = (over: Record<string, unknown> = {}) => ({ id: 'i1', version: 3, number: 12, projectId: 'p1', deletedAt: null, deletionId: null, project: { deletedAt: null }, ...over }) as never;
    const at = new Date();
    const goesOn = { project: { id: 'p1', keyPrefix: 'APP' }, fresh: false };
    const makesOne = { project: null, fresh: true };

    it('creates a new one, updates what nobody edited, keeps what somebody did and leaves the unchanged', () => {
        expect([
            itemOutcome(undefined, undefined, plan, goesOn),
            itemOutcome(entity(), state(), plan, goesOn),
            itemOutcome(entity(), state({ version: 4 }), plan, goesOn),
            itemOutcome(entity({ contentHash: 'new' }), state({ version: 9 }), plan, goesOn),
        ]).toEqual(['CREATED', 'UPDATED', 'KEPT_EDITED', 'UNCHANGED']);
    });

    it('makes anew what an undo took, also after the purge; what a person deleted, only in a project made anew', () => {
        const gone = { deletedAt: at, deletionId: 'd1' };
        expect([
            itemOutcome(entity({ undoneAt: at }), state(gone), plan, goesOn),
            itemOutcome(entity({ undoneAt: at }), undefined, plan, goesOn),
            itemOutcome(entity(), state(gone), plan, goesOn),
            itemOutcome(entity(), undefined, plan, goesOn),
            itemOutcome(entity(), state(gone), plan, makesOne),
            itemOutcome(entity(), undefined, plan, makesOne),
        ]).toEqual(['CREATED', 'CREATED', 'SKIPPED', 'SKIPPED', 'CREATED', 'CREATED']);
    });

    it('makes no second copy of one that is here: restored by hand after an undo, or moved to another project', () => {
        expect([
            itemOutcome(entity({ undoneAt: at }), state({ version: 5 }), plan, goesOn),
            itemOutcome(entity(), state({ projectId: 'p2', version: 5 }), plan, makesOne),
        ]).toEqual(['KEPT_EDITED', 'KEPT_EDITED']);
    });

    it('counts an item of a deleted project as here only when the import brings that project back', () => {
        const inDeleted = state({ project: { deletedAt: at } });
        expect([itemOutcome(entity(), inDeleted, plan, goesOn), itemOutcome(entity(), inDeleted, plan, { project: { id: 'p2', keyPrefix: 'OTH' }, fresh: false })]).toEqual(['UPDATED', 'SKIPPED']);
    });

    it("gives an item made anew its deleted copy's number in the same project, and counts the numbers as the write takes them", () => {
        const copy = state({ deletedAt: at, deletionId: 'd1' });
        expect([copyOf(entity({ undoneAt: at }), copy, goesOn), copyOf(entity({ undoneAt: at }), copy, makesOne), copyOf(entity(), copy, goesOn)]).toEqual([copy, null, null]);
        const numbers = new NumberPlan({ keepPrefix: 'APP', lastNumber: 20 });
        numbers.take({ keyPrefix: 'APP', keyNumber: 12 }, 12);
        // The copy took 21: the source's own 21 is no longer free, its 30 is.
        numbers.take({ keyPrefix: 'APP', keyNumber: 21 }, null);
        numbers.take({ keyPrefix: 'APP', keyNumber: 30 }, null);
        numbers.take({ keyPrefix: 'OTH', keyNumber: 31 }, null);
        expect(numbers.keys).toEqual({ kept: 2, renumbered: 1 });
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
