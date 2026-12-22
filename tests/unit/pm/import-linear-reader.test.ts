/**
 * The Linear reader against a fake Linear (Islestone module A40a): its queries as
 * written, parsed and answered field by field, so a field asked for and not read,
 * or read and not asked for, fails here.
 */
const mockLinear: { current: { safeFetch(url: string, init?: RequestInit): Promise<Response> } | null } = { current: null };
jest.mock('@/app-layer/automation/webhook-safety', () => ({
    ...jest.requireActual('@/app-layer/automation/webhook-safety'),
    safeFetch: (url: string, init?: RequestInit) => mockLinear.current!.safeFetch(url, init),
}));

import { connectLinear, isLinearFile, LINEAR_ISSUES_QUERY, linearFileSize, linearPartQuery, listLinearTeams, readLinearCatalogue, readLinearIssues, type LinearIssue } from '@/app-layer/integrations/providers/pm-import/linear';

import { buildLinearWorkspace, FILES } from '../../fixtures/pm-import/linear-workspace';
import { FakeLinear } from '../../helpers/pm-fake-linear';
import { complexityOf, parseQuery } from '../../helpers/pm-graphql-lite';

let fake: FakeLinear;
const conn = { apiKey: 'lin_api_fixture0000000000000000wxyz' }; // pragma: allowlist secret — a made-up key
beforeEach(() => {
    fake = new FakeLinear(buildLinearWorkspace(45));
    mockLinear.current = fake;
});

const everyIssue = async (): Promise<{ issues: LinearIssue[]; trashed: number }> => {
    const out: LinearIssue[] = [];
    let trashed = 0;
    let after: string | null = null;
    do {
        const page = await readLinearIssues(conn, 'team-alp', after);
        out.push(...page.issues);
        trashed += page.trashed;
        after = page.next;
    } while (after);
    return { issues: out, trashed };
};

describe("Linear's reader", () => {
    it('keeps every query under the 10,000 points Linear allows one', () => {
        const parts = (['labels', 'comments', 'relations', 'inverseRelations', 'attachments', 'history'] as const).map((p) => complexityOf(parseQuery(linearPartQuery(p))));
        const issues = complexityOf(parseQuery(LINEAR_ISSUES_QUERY));
        expect([issues > 5_000, issues < 9_500, Math.max(...parts) < 5_000]).toEqual([true, true, true]);
    });

    it('checks a key by the workspace it opens, sent by itself to one address', async () => {
        expect(await connectLinear(conn)).toEqual({ id: 'org1', name: 'Alpine Works', urlKey: 'alpine-works' });
        expect(fake.requests).toEqual([{ host: 'api.linear.app', what: 'Workspace', authorized: true, range: null }]);
        await expect(connectLinear({ apiKey: 'lin_api_wrong' })).rejects.toMatchObject({ name: 'IntegrationAuthError' });
    });

    it('lists the teams, and reads a team\'s states in their order with the archived ones, its zone and the initiatives', async () => {
        expect((await listLinearTeams(conn)).map((t) => t.key)).toEqual(['ALP', 'OTH']);
        const cat = await readLinearCatalogue(conn, 'team-alp');
        expect(cat).toMatchObject({ team: { id: 'team-alp', key: 'ALP', name: 'Alpine' }, timeZone: 'Europe/Sofia', initiatives: 2 });
        expect(cat.statuses.map((s) => s.type)).toEqual(['triage', 'backlog', 'unstarted', 'started', 'completed', 'canceled', 'duplicate', 'completed']);
        await expect(readLinearCatalogue(conn, 'team-none')).rejects.toMatchObject({ name: 'ImportSourceHttpError', status: 404 });
    });

    it('leaves the initiatives unknown when the key may not read them', async () => {
        fake.failOn = { pattern: /Initiatives/, code: 'FORBIDDEN' };
        expect((await readLinearCatalogue(conn, 'team-alp')).initiatives).toBeNull();
    });

    it('reads every issue of the team, archived ones too, the trash only counted, a long list to its end', async () => {
        const { issues, trashed } = await everyIssue();
        expect([issues.length, trashed]).toEqual([44, 1]);
        expect(issues.map((i) => i.identifier)).toEqual(expect.arrayContaining(['ALP-6', 'ALP-45']));
        expect(issues.some((i) => i.identifier === 'ALP-7' || i.identifier.startsWith('OTH'))).toBe(false);
        const first = issues.find((i) => i.identifier === 'ALP-1')!;
        expect([first.comments.length, first.commentsBeyond, first.links, first.reactions.length, first.history.length]).toEqual([12, 0, 2, 2, 2]);
        expect([fake.count(/^Issues$/), fake.count(/^Part$/)]).toEqual([3, 1]);
    });

    it('never keeps a part of an answer: errors beside the data stop the read, a limit is a wait', async () => {
        fake.failOn = { pattern: /Issues/, code: 'INTERNAL_SERVER_ERROR' };
        const partial = await readLinearIssues(conn, 'team-alp', null).catch((e: unknown) => e as Error);
        expect(partial).toMatchObject({ name: 'LinearUnreadableError', what: 'issues' });
        expect((partial as Error).message).not.toContain('secret');
        fake.failOn = { pattern: /Issues/, code: 'RATELIMITED', status: 400 };
        await expect(readLinearIssues(conn, 'team-alp', null)).rejects.toMatchObject({ name: 'IntegrationRateLimitedError', retryAfterMs: null });
        fake.failOn = null;
        fake.throttle = 1;
        await expect(readLinearIssues(conn, 'team-alp', null)).rejects.toMatchObject({ name: 'IntegrationRateLimitedError', retryAfterMs: 9_000 });
    });

    it("asks a file's size by its first byte, on Linear's own host alone", async () => {
        expect([await linearFileSize(conn, FILES.log), await linearFileSize(conn, FILES.empty), await linearFileSize(conn, FILES.gone)]).toEqual([14, 0, null]);
        expect(fake.requests.map((r) => r.range)).toEqual(['bytes=0-0', 'bytes=0-0', 'bytes=0-0']);
        await expect(linearFileSize(conn, 'https://files.example.com/x')).rejects.toMatchObject({ code: 'HOST_NOT_ALLOWED' });
        expect(fake.requests).toHaveLength(3);
        expect(['https://uploads.linear.app/a/b', 'https://uploads.linear.app.evil.test/a', 'http://uploads.linear.app/a'].map(isLinearFile)).toEqual([true, false, false]);
    });
});
