/**
 * No code of the PM module reaches the network but by a door that is named here
 * (Islestone module HD; the first line of Islestone's Hardening H5, "every
 * outbound request goes through `safeFetch`", same licensor).
 *
 * The three outside services each have a guard of their own that reads HOW they
 * send (`pm-import-egress`, `pm-calendar-sync-egress`,
 * `pm-chat-egress-and-receiver`). This one asks the wider question, over every
 * file of the module: which files can open a connection at all? A new `fetch`,
 * a `node:https`, a socket or an HTTP client anywhere in the module fails here
 * until it is `safeFetch` in a file somebody has judged.
 *
 * What `safeFetch` then refuses (a private address however it is written, a
 * public name that resolves to one, a redirect) and that it connects to the
 * address it checked, so a name cannot be bound anew in between, is
 * `tests/unit/webhook-safety.test.ts` and
 * `tests/unit/webhook-safety-dispatcher-egress.test.ts`; that a webhook of the
 * module meets it at the time of the request is `pm-webhooks.test.ts`.
 */
import { readFileSync } from 'node:fs';

import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';

/** A file of the module: under a folder named `pm` or `pm-…`, or so named itself. */
const OF_THE_MODULE = /(^|\/)pm(-[a-z0-9-]+)?(\/|\.)/;

/** Every way this repository's code can open a connection. */
const PRIMITIVES: ReadonlyArray<readonly [string, RegExp]> = [
    // A call or a hand-over of the global one: `fetch(…)`, `globalThis.fetch`, `fetchImpl: fetch`.
    ['fetch', /(?<![\w.'"`-]|typeof )fetch\s*(?=[(,;})])|\b(?:globalThis|window|self|global)\s*(?:\.\s*fetch\b|\[)/],
    ['safeFetch', /\bsafeFetch\s*\(/],
    // A declaration is no call: a job may be NAMED after what it fetches.
    ['another fetch', /(?<!function\s)\b(?!safeFetch\b)[a-z]\w*Fetch\s*\(/],
    ['a Node network module', /(?:\bfrom|\bimport|\brequire)\s*\(?\s*['"](?:node:)?(?:https?|http2|net|tls|dgram|dns(?:\/promises)?)['"]/],
    ['an HTTP or mail client', /(?:\bfrom|\bimport|\brequire)\s*\(?\s*['"](?:undici|axios|got|node-fetch|ky|superagent|nodemailer|ws|ioredis|googleapis|google-auth-library|@slack\/[\w-]+|@microsoft\/[\w-]+)['"]/],
    // Platform's bounded client of the two calendar APIs: a send of its own is a door like any other.
    ["Platform's calendar client", /\bcreateCalendarSend\s*\(/],
    ['a browser channel', /\bXMLHttpRequest\b|\bsendBeacon\b|\bnew\s+(?:EventSource|WebSocket|HocuspocusProviderWebsocket)\b/],
];

/** Who may, and by what. The server's are `safeFetch`, but where nobody chooses the address: each of those says why. */
const SERVER_DOORS: Readonly<Record<string, readonly string[]>> = {
    'src/app-layer/integrations/providers/pm-calendar/provider-next-link.ts': ['safeFetch'],
    'src/app-layer/integrations/providers/pm-chat/provider-http.ts': ['safeFetch'],
    'src/app-layer/integrations/providers/pm-chat/response-url.ts': ['safeFetch'],
    'src/app-layer/integrations/providers/pm-import/provider-http.ts': ['safeFetch'],
    'src/lib/pm/intake/email/resend-download.ts': ['safeFetch'],
    'src/lib/pm/webhooks/send.ts': ['safeFetch'],
    // Google's or Microsoft's calendar API, a constant each, asked before every send (`pm-calendar-sync-egress`).
    'src/app-layer/integrations/providers/pm-calendar/provider-http.ts': ["Platform's calendar client"],
    // Resend's API, a constant, with the deployment's own key.
    'src/lib/pm/intake/email/resend-api.ts': ['fetch'],
    // The deployment's own: its collaboration server's private port, signed; and its Redis.
    'src/lib/pm/collab/internal.ts': ['fetch'],
    'src/lib/pm/live/notice-subscriber.ts': ['an HTTP or mail client'],
    // The collaboration server listens; it calls nobody.
    'src/lib/pm/collab/internal-server.ts': ['a Node network module'],
    'src/lib/pm/collab/server.ts': ['a Node network module'],
};
/** The browser talks to its own origin alone; the Content-Security-Policy's `connect-src` is the other half. */
const BROWSER_DOORS: Readonly<Record<string, readonly string[]>> = {
    'src/components/pm/intake/public/ConfirmAddress.tsx': ['fetch'],
    'src/components/pm/intake/public/PublicIntakeForm.tsx': ['fetch'],
    'src/components/pm/live/change-notice-stream.ts': ['a browser channel'],
    'src/lib/pm/collab/shared-socket.ts': ['a browser channel'],
    'src/lib/pm/data/api-client.ts': ['fetch'],
    // The module's own reads, several of one moment in one request (`GET pm/together`).
    'src/lib/pm/reads-together.ts': ['fetch'],
};
const DOORS = { ...SERVER_DOORS, ...BROWSER_DOORS };

const waysOut = (source: string): string[] => PRIMITIVES.filter(([, re]) => re.test(source)).map(([name]) => name);

const population = repoFiles({ under: 'src', extensions: ['.ts', '.tsx', '.mjs', '.js'] })
    .map((file) => repoRelative(file))
    .filter((rel) => OF_THE_MODULE.test(rel))
    .map((rel) => ({ rel, text: codeOf(readFileSync(rel, 'utf8')) }));
const textOf = (rel: string): string => population.find((f) => f.rel === rel)?.text ?? '';

describe('the PM module reaches the network by its named doors alone', () => {
    it('reads the whole module: routes, usecases, providers, library and components', () => {
        expect(population.length).toBeGreaterThan(1_200);
        const roots = ['src/app/api/t/[tenantSlug]/pm/', 'src/app-layer/usecases/pm/', 'src/app-layer/integrations/providers/pm-', 'src/lib/pm/', 'src/lib/modules/pm/', 'src/components/pm/'];
        expect(roots.filter((root) => !population.some((f) => f.rel.startsWith(root)))).toEqual([]);
    });

    it('no other file opens a connection of any kind, and each door opens only what it says', () => {
        const found = population.map((f) => [f.rel, waysOut(f.text)] as const).filter(([, ways]) => ways.length > 0);
        expect(Object.fromEntries(found)).toEqual(DOORS);
    });

    it('Resend is asked at an address written in the code, and no redirect is followed', () => {
        const text = textOf('src/lib/pm/intake/email/resend-api.ts');
        expect(text).toContain("RESEND_API_ORIGIN = 'https://api.resend.com'");
        expect(text.split('fetch(')).toHaveLength(2);
        expect(text).toContain('fetch(`${RESEND_API_ORIGIN}/');
        expect(text).toContain("redirect: 'error'");
    });

    it("the deployment's own port is the one its environment names, never a caller's", () => {
        const text = textOf('src/lib/pm/collab/internal.ts');
        expect(text).toContain('base: string | undefined = env.COLLAB_INTERNAL_URL');
        expect(text.split('fetchImpl(')).toHaveLength(2);
    });

    it("the browser's requests name their own origin", () => {
        expect(textOf('src/components/pm/intake/public/ConfirmAddress.tsx')).toContain("fetch('/api/pm-intake/");
        expect(textOf('src/components/pm/intake/public/PublicIntakeForm.tsx')).toContain('fetch(`/api/pm-intake/');
    });

    it('the detector sees what it is for, and nothing in prose or a longer name', () => {
        const of = (source: string) => waysOut(codeOf(source));
        expect(of('await fetch(url);')).toEqual(['fetch']);
        expect(of('const send = globalThis.fetch;')).toEqual(['fetch']);
        expect(of('call({ impl: fetch });')).toEqual(['fetch']);
        expect(of('function send(impl: typeof fetch): typeof fetch {')).toEqual([]);
        expect(of('await boundedFetch(url);')).toEqual(['another fetch']);
        expect(of('await safeFetch(url);')).toEqual(['safeFetch']);
        expect(of("import https from 'node:https';")).toEqual(['a Node network module']);
        expect(of("const { request } = await import('undici');")).toEqual(['an HTTP or mail client']);
        expect(of("new WebSocket('wss://elsewhere');")).toEqual(['a browser channel']);
        expect(of("// fetch(url)\nqueue.refetch(); const scheme = 'https';\nasync function runEmailFetch(job) {}")).toEqual([]);
    });
});
