/**
 * A fake Jira Cloud site, installed at the import's one fetch seam (`safeFetch`,
 * which `pm-import/provider-http.ts` calls), so no test reaches a real host
 * (Islestone module A39c; Islestone's `tests/helpers/fake-import-provider.ts`,
 * sub-phase 5.5b, same licensor).
 *
 * It answers the routes the reader calls from a `JiraFixtureSite`; any other host
 * or route is a 404, and every request is recorded (method, URL, whether it
 * carried a credential), so a test reads exactly what left. Knobs: a refused
 * credential, a scoped token (the site refuses it, the gateway takes it), throttled
 * answers, a failing route, a media redirect to somewhere else or twice, and extra
 * issues of another project in the search.
 */
import { RedirectNotAllowedError } from '@/app-layer/automation/webhook-safety';

import type { JiraFixtureIssue, JiraFixtureSite } from '../fixtures/pm-import/jira-site';
import { buildJiraSite, EMBEDDED_COMMENTS } from '../fixtures/pm-import/jira-site';

export interface FakeJiraRequest {
    method: string;
    url: string;
    authorized: boolean;
    /** The JSON body of a POST. */
    body: unknown;
}

const MEDIA = 'https://api.media.atlassian.com';
const GATEWAY = 'https://api.atlassian.com';

export class FakeJiraSite {
    requests: FakeJiraRequest[] = [];
    /** 401 on every authenticated route. */
    refuse = false;
    /** The token is a scoped one: the site answers 401, the gateway answers. */
    scopedOnly = false;
    /** Answer the next N requests matching `throttleOn` with a 429. */
    throttle = 0;
    throttleOn: RegExp = /./;
    retryAfter = 7;
    /** Answer requests whose path matches with this status. */
    failOn: { pattern: RegExp; status: number } | null = null;
    /** The content route redirects here instead of the media origin. */
    mediaRedirectTo: ((attachmentId: string) => string) | null = null;
    /** The media origin answers with a second redirect. */
    mediaRedirectsAgain = false;
    /** The search's page size, at most the request's `maxResults`. */
    pageSize = 100;
    /** Issues the search returns beyond the project's (a JQL filter reaching another project). */
    extraIssues: JiraFixtureIssue[] = [];
    /** Answer the search with a body that does not parse. */
    garbleSearch = false;
    /** The search's answer is past the import's bound when it is asked for any of these fields. */
    tooLargeWith: ReadonlySet<string> = new Set();

    constructor(readonly fixture: JiraFixtureSite) {}

    /** The `safeFetch` stand-in. */
    readonly safeFetch = async (rawUrl: string, init?: RequestInit): Promise<Response> => {
        const url = new URL(rawUrl);
        const method = (init?.method ?? 'GET').toUpperCase();
        const auth = new Headers(init?.headers).get('authorization');
        this.requests.push({ method, url: url.toString(), authorized: auth !== null, body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null });
        return this.route(url, method, auth, init);
    };

    private json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
        return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
    }

    private expected(): string {
        return `Basic ${Buffer.from(`${this.fixture.email}:${this.fixture.token}`, 'utf8').toString('base64')}`;
    }

    private async route(url: URL, method: string, auth: string | null, init?: RequestInit): Promise<Response> {
        const f = this.fixture;
        if (url.origin === MEDIA) {
            if (auth !== null) return this.json({ error: 'a media link takes no credential here' }, 400);
            if (this.mediaRedirectsAgain) throw new RedirectNotAllowedError(302, `${MEDIA}/file/again`);
            const m = /^\/file\/([^/]+)\/binary$/.exec(url.pathname);
            const bytes = m ? f.files.get(decodeURIComponent(m[1]!)) : undefined;
            if (!bytes || url.searchParams.get('token') !== 'media-token') return this.json({}, 404);
            return new Response(bytes.slice(), { status: 200, headers: { 'content-type': 'application/octet-stream', 'content-length': String(bytes.byteLength) } });
        }
        let path: string;
        let onGateway = false;
        if (url.origin === `https://${f.site}`) path = url.pathname;
        else if (url.origin === GATEWAY && url.pathname.startsWith(`/ex/jira/${f.cloudId}/`)) {
            path = url.pathname.slice(`/ex/jira/${f.cloudId}`.length);
            onGateway = true;
        } else return this.json({ errorMessages: ['no such host'] }, 404);

        if (path === '/_edge/tenant_info' && !onGateway) return this.json({ cloudId: f.cloudId });
        if (this.throttle > 0 && this.throttleOn.test(path)) {
            this.throttle--;
            return this.json({ errorMessages: ['Rate limited'] }, 429, { 'retry-after': String(this.retryAfter) });
        }
        if (this.failOn?.pattern.test(path)) return this.json({ errorMessages: ['failed'] }, this.failOn.status);
        const accepted = !this.refuse && auth === this.expected() && (!this.scopedOnly || onGateway);
        if (!accepted) return this.json({ errorMessages: ['Client must be authenticated'] }, 401, { 'x-seraph-loginreason': 'AUTHENTICATED_FAILED' });

        const q = url.searchParams;
        if (path === '/rest/api/3/myself') return this.json({ accountId: '5b10a2844c20165700ede2ff', displayName: 'Importer' });
        if (path === '/rest/api/3/project/search') {
            const all = [f.project, f.otherProject];
            const startAt = Number(q.get('startAt') ?? 0);
            const max = Number(q.get('maxResults') ?? 50);
            const values = all.slice(startAt, startAt + max);
            return this.json({ values, total: all.length, isLast: startAt + max >= all.length, startAt });
        }
        const project = /^\/rest\/api\/3\/project\/([^/]+)(\/statuses|\/versions)?$/.exec(path);
        if (project) {
            const key = decodeURIComponent(project[1]!);
            if (key !== f.project.key) return this.json({ errorMessages: ['No project could be found'] }, 404);
            if (project[2] === '/statuses') return this.json(f.issueTypes);
            if (project[2] === '/versions') return this.json(f.versions);
            return this.json(f.project);
        }
        if (path === '/rest/api/3/priority') return this.json(f.priorities);
        if (path === '/rest/api/3/issueLinkType') return this.json({ issueLinkTypes: f.linkTypes });
        if (path === '/rest/api/3/field') return this.json(f.fields);
        if (path === '/rest/api/3/search/jql' && method === 'POST') {
            if (this.garbleSearch) return this.json({ issues: 'not a list' });
            const asked = JSON.parse(String(init?.body ?? '{}')) as { fields: string[]; nextPageToken?: string; maxResults?: number };
            if (asked.fields.some((id) => this.tooLargeWith.has(id))) return this.json({ issues: [] }, 200, { 'content-length': String(64 * 1024 * 1024) });
            const all = [...f.issues, ...this.extraIssues];
            const start = Number(asked.nextPageToken ?? 0);
            const size = Math.min(this.pageSize, asked.maxResults ?? 50);
            // As Jira does: only the fields asked for.
            const page = all.slice(start, start + size).map((i) => ({ ...i, fields: Object.fromEntries(Object.entries(i.fields).filter(([id]) => asked.fields.includes(id))) }));
            const next = start + size < all.length ? String(start + size) : undefined;
            return this.json({ issues: page, ...(next ? { nextPageToken: next } : {}) });
        }
        const comment = /^\/rest\/api\/3\/issue\/([^/]+)\/comment$/.exec(path);
        if (comment) {
            const list = f.comments.get(decodeURIComponent(comment[1]!)) ?? [];
            const startAt = Number(q.get('startAt') ?? 0);
            const max = Math.min(EMBEDDED_COMMENTS, Number(q.get('maxResults') ?? 50));
            return this.json({ comments: list.slice(startAt, startAt + max), total: list.length, startAt, maxResults: max });
        }
        if (path === '/rest/api/3/changelog/bulkfetch' && method === 'POST') {
            const body = JSON.parse(String(init?.body ?? '{}')) as { issueIdsOrKeys: string[]; nextPageToken?: string };
            // A page carries the changelogs of at most 40 issues.
            const start = Number(body.nextPageToken ?? 0);
            const ids = body.issueIdsOrKeys.slice(start, start + 40);
            const next = start + 40 < body.issueIdsOrKeys.length ? String(start + 40) : undefined;
            return this.json({ issueChangeLogs: ids.map((id) => ({ issueId: id, changeHistories: f.histories.get(id) ?? [] })), ...(next ? { nextPageToken: next } : {}) });
        }
        const content = /^\/rest\/api\/3\/attachment\/content\/([^/]+)$/.exec(path);
        if (content) {
            const id = decodeURIComponent(content[1]!);
            if (!f.files.has(id)) return this.json({}, 404);
            const to = this.mediaRedirectTo ? this.mediaRedirectTo(id) : `${MEDIA}/file/${encodeURIComponent(id)}/binary?token=media-token&client=fixture`;
            throw new RedirectNotAllowedError(303, to);
        }
        return this.json({ errorMessages: [`no route ${path}`] }, 404);
    }

    /** Requests to a path (matched on the URL). */
    count(pattern: RegExp): number {
        return this.requests.filter((r) => pattern.test(r.url)).length;
    }
}

let shared: FakeJiraSite | null = null;

/** One small site shared by a suite's mock and its fixtures (the permission matrix). */
export function sharedJiraSite(): FakeJiraSite {
    shared ??= new FakeJiraSite(buildJiraSite(200));
    return shared;
}

/** Whether a URL is one the fake answers (a Jira site, Atlassian's gateway or media origin). */
export function isAtlassianUrl(url: string): boolean {
    try {
        return /(^|\.)atlassian\.(net|com)$/.test(new URL(url).hostname);
    } catch {
        return false;
    }
}
