/**
 * The Jira Cloud reader over a fake site (Islestone module A39c; Islestone's
 * `providers/import/jira.ts`, sub-phase 5.5b, same licensor; its owner decisions
 * 719, 720 and 723). The site answers at `safeFetch`, so the reader, its schemas
 * and `provider-http.ts` run as they are:
 *
 *   - a classic token on the site, a scoped one through Atlassian's gateway, a
 *     refused one an authentication failure, and the token never in a message;
 *   - the project list and a project's catalogue, read once each;
 *   - every issue once across the search's pages, an issue's comments past those
 *     the search carries, and the changelogs a hundred issues at a time;
 *   - an answer of another shape is unreadable, not a crash;
 *   - an attachment through the media hop, its bytes as Jira holds them.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const mockSite: { current: { safeFetch: (url: string, init?: RequestInit) => Promise<Response> } | null } = { current: null };
jest.mock('@/app-layer/automation/webhook-safety', () => ({
    ...jest.requireActual('@/app-layer/automation/webhook-safety'),
    safeFetch: (url: string, init?: RequestInit) => mockSite.current!.safeFetch(url, init),
}));

import { IntegrationAuthError, IntegrationRateLimitedError } from '@/app-layer/integrations/http-resilience';
import {
    connectJira,
    downloadJiraAttachment,
    jiraSearchFields,
    JiraUnreadableError,
    listJiraProjects,
    readAllJiraComments,
    readJiraCatalogue,
    readJiraChangelogs,
    readSprints,
    searchJiraIssues,
    type JiraConnection,
} from '@/app-layer/integrations/providers/pm-import/jira';
import { JIRA_SOURCE } from '@/app-layer/usecases/pm/import-jira-run';

import { buildJiraSite, EMBEDDED_COMMENTS, FIELD, LEFT_FIELD } from '../../fixtures/pm-import/jira-site';
import { FakeJiraSite } from '../../helpers/pm-fake-jira';

const SIZE = 250;
const fixture = buildJiraSite(SIZE, { emails: ['ana@example.com', 'ben@example.com'] });
const credential = { email: fixture.email, token: fixture.token };
const conn: JiraConnection = { site: fixture.site, cloudId: fixture.cloudId, route: 'site', credential };
let site: FakeJiraSite;
beforeEach(() => {
    site = new FakeJiraSite(fixture);
    mockSite.current = site;
});

describe('connecting a site', () => {
    it("reads the cloud id without the credential, then the account on the site", async () => {
        expect(await connectJira(fixture.site, credential)).toEqual({ cloudId: fixture.cloudId, route: 'site', accountId: expect.any(String) });
        expect(site.requests.map((r) => [new URL(r.url).pathname, r.authorized])).toEqual([
            ['/_edge/tenant_info', false],
            ['/rest/api/3/myself', true],
        ]);
    });

    it('takes a scoped token through the gateway', async () => {
        site.scopedOnly = true;
        expect(await connectJira(fixture.site, credential)).toMatchObject({ route: 'gateway' });
        expect(new URL(site.requests.at(-1)!.url).origin).toBe('https://api.atlassian.com');
        expect(await listJiraProjects({ ...conn, route: 'gateway' })).toHaveLength(2);
    });

    it('a refused token is an authentication failure that names neither the token nor the address', async () => {
        site.refuse = true;
        const err = await connectJira(fixture.site, credential).catch((e: unknown) => e as Error);
        expect(err).toBeInstanceOf(IntegrationAuthError);
        expect((err as Error).message).not.toContain(fixture.token);
        expect((err as Error).message).not.toContain(fixture.email);
        expect((err as Error).message).not.toContain('myself');
    });
});

describe('reading a project', () => {
    it('lists the projects and reads the catalogue: statuses once each, types, link types, versions and the plan’s fields', async () => {
        expect((await listJiraProjects(conn)).map((p) => p.key)).toEqual([fixture.project.key, fixture.otherProject.key]);
        const catalogue = await readJiraCatalogue(conn, fixture.project.key);
        expect(catalogue.project).toMatchObject({ key: fixture.project.key });
        expect(catalogue.statuses.map((s) => s.id).sort()).toEqual([...new Set(fixture.issueTypes.flatMap((t) => t.statuses.map((s) => s.id)))].sort());
        expect(catalogue.types.map((t) => t.id)).toEqual(fixture.issueTypes.map((t) => t.id));
        expect(catalogue.linkTypes).toHaveLength(fixture.linkTypes.length);
        expect(catalogue.fields).toEqual({ sprint: FIELD.sprint, storyPoints: FIELD.storyPoints, startDate: FIELD.startDate });
        // The custom fields the import leaves, by name; not the rank, which Jira fills in itself.
        expect(catalogue.customFields).toEqual([{ id: LEFT_FIELD.severity, name: 'Severity' }, { id: LEFT_FIELD.customer, name: 'Customer' }]);
    });

    it('reads every issue once across the pages of the search', async () => {
        const fields = jiraSearchFields({ sprint: FIELD.sprint, storyPoints: FIELD.storyPoints, startDate: FIELD.startDate });
        const keys: string[] = [];
        let token: string | null = null;
        do {
            const page: Awaited<ReturnType<typeof searchJiraIssues>> = await searchJiraIssues(conn, `project = ${fixture.project.key}`, fields, token);
            expect(page.issues.length).toBeLessThanOrEqual(100);
            keys.push(...page.issues.map((i) => i.key));
            token = page.nextPageToken;
        } while (token);
        expect(keys).toHaveLength(SIZE);
        expect(new Set(keys).size).toBe(SIZE);
    });

    it('counts what a page holds in the custom fields it leaves, and says of a site with more of them than it asks for that not all were counted', async () => {
        const { customFields, ...catalogue } = await readJiraCatalogue(conn, fixture.project.key);
        const scope = { kind: 'jira' as const, version: 1 as const, site: fixture.site, cloudId: fixture.cloudId, jql: null, catalogue, customFields };
        const page = await JIRA_SOURCE.readPage(conn, scope, null);
        const first = fixture.issues.slice(0, page.staged.length);
        const holding = (id: string) => first.filter((i) => i.fields[id]).length;
        expect(page.held).toEqual({ [LEFT_FIELD.severity]: holding(LEFT_FIELD.severity), [LEFT_FIELD.customer]: holding(LEFT_FIELD.customer) });
        expect(page.counted.customUnread).toBe(0);
        // Their values are counted, never kept.
        expect(JSON.stringify(page.staged)).not.toMatch(/Major|Harbour Ltd/);
        const beyond = await JIRA_SOURCE.readPage(conn, { ...scope, customFieldsBeyond: true }, null);
        expect(beyond).toMatchObject({ held: page.held, counted: { customUnread: page.staged.length } });
        // An import made before the custom fields were read holds none of them.
        expect((await JIRA_SOURCE.readPage(conn, { ...scope, customFields: undefined }, null)).held).toEqual({});
    });

    it('reads the comments past those the search carries, and the changelogs of the issues asked', async () => {
        const [issueId, comments] = [...fixture.comments].sort((a, b) => b[1].length - a[1].length)[0]!;
        const read = await readAllJiraComments(conn, issueId);
        expect(read.total).toBe(comments.length);
        expect(read.comments.map((c) => c.id)).toEqual(comments.map((c) => c.id));
        expect(comments.length).toBeGreaterThan(EMBEDDED_COMMENTS);
        const ids = fixture.issues.slice(0, 100).map((i) => i.id);
        const logs = await readJiraChangelogs(conn, ids);
        expect([...logs.keys()].sort()).toEqual([...ids].sort());
        for (const id of ids) expect(logs.get(id)!.map((h) => h.id)).toEqual((fixture.histories.get(id) ?? []).map((h) => h.id));
        expect(await readJiraChangelogs(conn, [])).toEqual(new Map());
    });

    it('reads a change that names no new value as none, never as the word every object has for its text', async () => {
        const { id } = fixture.issues[0]!;
        const kept = fixture.histories.get(id)!;
        fixture.histories.set(id, [{ id: '1', author: null, created: '2025-01-02T00:00:00.000+0000', items: [{ field: 'labels', fromString: 'old' } as never] }]);
        try {
            expect((await readJiraChangelogs(conn, [id])).get(id)!.map((h) => h.items)).toEqual([[{ field: 'labels', from: 'old', to: undefined }]]);
        } finally {
            fixture.histories.set(id, kept);
        }
    });

    it('an answer of another shape is unreadable; a throttle carries its wait; a sprint field of another shape is none', async () => {
        site.garbleSearch = true;
        await expect(searchJiraIssues(conn, 'project = X', ['summary'], null)).rejects.toBeInstanceOf(JiraUnreadableError);
        site.garbleSearch = false;
        site.throttle = 1;
        const throttled = await searchJiraIssues(conn, 'project = X', ['summary'], null).catch((e: unknown) => e as Error);
        expect(throttled).toBeInstanceOf(IntegrationRateLimitedError);
        expect(throttled).toMatchObject({ retryAfterMs: site.retryAfter * 1_000 });
        expect([readSprints(null), readSprints('Sprint 1'), readSprints([{ odd: true }])]).toEqual([[], [], []]);
    });
});

describe('an attachment', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-import-jira-'));
    afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

    it('comes through the one media hop, without the credential there, as Jira holds it', async () => {
        const [id, bytes] = [...fixture.files][0]!;
        const target = path.join(dir, 'one');
        expect(await downloadJiraAttachment(conn, id, target, BigInt(10_000_000))).toBe(BigInt(bytes.byteLength));
        expect(fs.readFileSync(target).equals(Buffer.from(bytes))).toBe(true);
        expect(site.requests.map((r) => [new URL(r.url).hostname, r.authorized])).toEqual([
            [fixture.site, true],
            ['api.media.atlassian.com', false],
        ]);
    });

    it('is refused when Jira sends it anywhere else', async () => {
        const [id] = [...fixture.files][0]!;
        site.mediaRedirectTo = () => 'https://169.254.169.254/latest/meta-data/';
        await expect(downloadJiraAttachment(conn, id, path.join(dir, 'two'), BigInt(10_000_000))).rejects.toMatchObject({ code: 'REDIRECT_REFUSED' });
        expect(fs.existsSync(path.join(dir, 'two'))).toBe(false);
        expect(site.requests.some((r) => r.url.includes('169.254'))).toBe(false);
    });
});
