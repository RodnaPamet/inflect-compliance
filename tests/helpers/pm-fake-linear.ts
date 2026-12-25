/**
 * A fake Linear, installed at the import's one fetch seam (`safeFetch`), so no
 * test reaches a real host (Islestone module A40a). It answers the reader's own
 * queries from a `LinearFixture` through `pm-graphql-lite.ts`, archived issues only
 * when a query asks for them, and the files with their size and bytes; any other
 * host is a 404. Every request is recorded with its host and whether it carried the
 * key, so a test reads exactly what left.
 */
import { RedirectNotAllowedError } from '@/app-layer/automation/webhook-safety';

import type { LinearFixture } from '../fixtures/pm-import/linear-workspace';
import { answer, parseQuery } from './pm-graphql-lite';

export interface FakeLinearRequest {
    host: string;
    /** The query's name, or the file's address. */
    what: string;
    authorized: boolean;
    range: string | null;
}

type Row = Record<string, unknown>;

export class FakeLinear {
    requests: FakeLinearRequest[] = [];
    /** Answer the next N requests matching `throttleOn` with a 429. */
    throttle = 0;
    throttleOn: RegExp = /./;
    /** Answer the queries matching this with GraphQL errors beside partial data, HTTP 200 unless said. */
    failOn: { pattern: RegExp; code: string; status?: number } | null = null;
    /** The files' host redirects. */
    filesRedirect = false;

    constructor(readonly fixture: LinearFixture) {}

    readonly safeFetch = async (rawUrl: string, init?: RequestInit): Promise<Response> => {
        const url = new URL(rawUrl);
        const headers = new Headers(init?.headers);
        const auth = headers.get('authorization');
        const body = url.host === 'api.linear.app' ? (JSON.parse(String(init?.body)) as { query: string; variables: Row }) : null;
        const what = body ? (/^query (\w+)/.exec(body.query)?.[1] ?? '?') : url.toString();
        this.requests.push({ host: url.host, what, authorized: auth !== null, range: headers.get('range') });
        const json = (value: unknown, status = 200, more: Record<string, string> = {}) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json', ...more } });
        if (this.throttle > 0 && this.throttleOn.test(what)) {
            this.throttle--;
            return json({ errors: [{ message: 'Rate limit exceeded', extensions: { code: 'RATELIMITED' } }] }, 429, { 'retry-after': '9' });
        }
        if (auth !== this.fixture.apiKey) return json({ errors: [{ message: 'Authentication required', extensions: { code: 'AUTHENTICATION_ERROR' } }] }, body ? 400 : 401);
        if (body && url.toString() === 'https://api.linear.app/graphql') {
            const data = answer(this.root(), parseQuery(body.query, body.variables));
            if (this.failOn?.pattern.test(what)) return json({ data, errors: [{ message: 'secret detail', extensions: { code: this.failOn.code } }] }, this.failOn.status ?? 200);
            return json({ data });
        }
        if (url.host === 'uploads.linear.app') return this.file(url, headers.get('range'));
        return json({}, 404);
    };

    private root(): Row {
        const { organization, teams, initiatives, issues } = this.fixture;
        const teamOf = (args: Row) => ((args.filter as { team?: { id: { eq: string } } }).team?.id.eq ?? null);
        return {
            organization,
            initiatives,
            teams: (args: Row) => {
                const id = (args.filter as { id?: { eq: string } } | undefined)?.id?.eq;
                return id === undefined ? teams : teams.filter((t) => t.id === id);
            },
            issues: (args: Row) => issues.filter((i) => i.team.id === teamOf(args) && (args.includeArchived === true || i.archivedAt === null)),
            issue: (args: Row) => issues.find((i) => i.id === args.id) ?? null,
        };
    }

    private file(url: URL, range: string | null): Response {
        if (this.filesRedirect) throw new RedirectNotAllowedError(302, 'https://files.example.com/x');
        const bytes = this.fixture.files.get(url.toString());
        if (!bytes) return new Response('gone', { status: 404 });
        if (range === null) return new Response(bytes.slice(), { status: 200, headers: { 'content-length': String(bytes.byteLength) } });
        if (bytes.byteLength === 0) return new Response(null, { status: 416, headers: { 'content-range': 'bytes */0' } });
        return new Response(bytes.slice(0, 1), { status: 206, headers: { 'content-range': `bytes 0-0/${bytes.byteLength}`, 'content-length': '1' } });
    }

    count(pattern: RegExp): number {
        return this.requests.filter((r) => pattern.test(r.what)).length;
    }
}
