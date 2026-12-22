/**
 * Linear as a source of the shared import run (Islestone module A40a): a page as
 * staged, with the size of each file its issues name asked once; what the dry run
 * says is not imported; and the code each of a source's failures stops with. The
 * run itself is `tests/integration/pm-import-linear.test.ts`'s.
 */
const mockLinear: { current: { safeFetch(url: string, init?: RequestInit): Promise<Response> } | null } = { current: null };
jest.mock('@/app-layer/automation/webhook-safety', () => ({
    ...jest.requireActual('@/app-layer/automation/webhook-safety'),
    safeFetch: (url: string, init?: RequestInit) => mockLinear.current!.safeFetch(url, init),
}));

import { IntegrationAuthError } from '@/app-layer/integrations/http-resilience';
import { ImportDownloadTooLargeError, ImportSourceHttpError } from '@/app-layer/integrations/providers/pm-import/provider-http';
import { importFailureOf } from '@/app-layer/usecases/pm/import-issue-run';
import { LINEAR_SOURCE } from '@/app-layer/usecases/pm/import-linear-run';
import type { LinearScope } from '@/app-layer/usecases/pm/work-import';

import { buildLinearWorkspace, FILES } from '../../fixtures/pm-import/linear-workspace';
import { FakeLinear } from '../../helpers/pm-fake-linear';

const fixture = buildLinearWorkspace(30);
const linear = new FakeLinear(fixture);
const conn = { apiKey: fixture.apiKey };
const scope: LinearScope = {
    kind: 'linear',
    version: 1,
    site: 'linear.app/alpine',
    workspaceId: 'org1',
    catalogue: { team: { id: 'team-alp', key: 'ALP', name: 'Alpine' }, statuses: [], timeZone: 'Europe/Sofia', initiatives: 2 },
};
beforeAll(() => {
    mockLinear.current = linear;
});

it('stages the team a page at a time and asks each file its size once', async () => {
    const first = await LINEAR_SOURCE.readPage(conn, scope, null);
    const page = await LINEAR_SOURCE.readPage(conn, scope, first.next);
    const asked = linear.requests.filter((r) => r.host === 'uploads.linear.app');
    expect(first.next).not.toBeNull();
    expect(page.next).toBeNull();
    expect(first.staged.length + page.staged.length).toBe(fixture.issues.filter((i) => i.team.id === 'team-alp' && !i.trashed).length);
    expect(asked.length).toBeGreaterThan(0);
    expect(new Set(asked.map((r) => r.what)).size).toBe(asked.length);
    expect(asked.filter((r) => r.range !== 'bytes=0-0')).toEqual([]);
    expect(Object.values(FILES)).toEqual(expect.arrayContaining(asked.map((r) => r.what)));
    expect(Object.keys(page.counted).sort()).toEqual(['commentsBeyond', 'links', 'reactions', 'trashed']);
});

it('counts what the import leaves, the initiatives too', () => {
    expect(LINEAR_SOURCE.notImported(scope)).toEqual({ comments: 0, reactions: 0, external: 0, trashed: 0, initiatives: 2 });
    const stage = { issues: 30, done: true, next: null, reactions: 4, links: 3, commentsBeyond: 1, trashed: 5 } as unknown as LinearScope['stage'];
    expect(LINEAR_SOURCE.notImported({ ...scope, stage })).toEqual({ comments: 1, reactions: 4, external: 3, trashed: 5, initiatives: 2 });
});

it('names the code a failure of the source stops the import with, and leaves our own alone', () => {
    const failures = [new ImportDownloadTooLargeError(), new IntegrationAuthError(401, 'https://api.linear.app'), new ImportSourceHttpError(503), new ImportSourceHttpError(404), new Error('ours')];
    expect(failures.map(importFailureOf)).toEqual(['FILE_TOO_LARGE', 'SOURCE_REFUSED', 'SOURCE_UNREACHABLE', 'SOURCE_NOT_FOUND', null]);
});
