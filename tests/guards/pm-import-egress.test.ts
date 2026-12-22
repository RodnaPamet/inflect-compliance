/**
 * THE PM MODULE'S IMPORTS HAVE ONE WAY OUT (Islestone module A39c; Islestone's
 * guard `import-egress`, sub-phase 5.5b, same licensor; its owner decision 723).
 *
 *   1. Every import file (the provider folder, the usecases, the job, the library,
 *      the routes and the pages) calls no fetch of any name, except
 *      `pm-import/provider-http.ts`, which calls `safeFetch(` once, inside its
 *      private `send`.
 *   2. In that file, every function that calls `send(` checks the address's origin
 *      (`importOriginOf(`) before its first `send(`, and an attachment's second hop
 *      is checked to be the media origin before it is sent; `send` is never
 *      exported.
 *
 * So no import code reaches a host a source or a person chose but a Jira Cloud
 * site, Atlassian's gateway or the one media hop. The population comes from git;
 * the detector proves itself against planted sources.
 */
import { readFileSync } from 'node:fs';

import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf, functionBodyOf } from '../helpers/source-blocks';

const IMPORT_PATHS = [
    /^src\/app-layer\/integrations\/providers\/pm-import\//,
    /^src\/app-layer\/usecases\/pm\/(?:import-|work-import)/,
    /^src\/app-layer\/repositories\/pm\/ImportRepository\.ts$/,
    /^src\/lib\/pm\/import\//,
    /^src\/components\/pm\/import\//,
    /^src\/app\/api\/t\/\[tenantSlug\]\/pm\/imports\//,
    /^src\/app\/api\/t\/\[tenantSlug\]\/pm\/import-sources\//,
];
const HTTP_MODULE = 'src/app-layer/integrations/providers/pm-import/provider-http.ts';
const FETCH_CALL = /\b\w*fetch\s*\(/gi;
const SENDERS = ['importRequest', 'downloadFromSource', 'fileSizeAtSource'];

interface Source {
    rel: string;
    text: string;
}

const bodyOf = (text: string, name: string): string => {
    try {
        return functionBodyOf(text, name);
    } catch {
        return '';
    }
};

/** Whether the provider module fetches once, privately, and only after it has checked where to. */
function sendsAfterChecking(text: string): boolean {
    const calls = text.match(FETCH_CALL) ?? [];
    const once = calls.length === 1 && /^safeFetch\s*\($/.test(calls[0]!) && /\bsafeFetch\s*\(/.test(bodyOf(text, 'send'));
    const hidden = !/export\s+(?:async\s+)?function\s+send\b/.test(text);
    const checked = SENDERS.every((name) => {
        const body = bodyOf(text, name);
        const check = body.indexOf('importOriginOf(');
        const send = body.search(/\bsend\s*\(/);
        return check > -1 && send > -1 && check < send;
    });
    const download = bodyOf(text, 'downloadFromSource');
    const sends = [...download.matchAll(/\bsend\s*\(/g)].map((m) => m.index);
    const media = download.indexOf("!== 'media'");
    return once && hidden && checked && sends.length === 2 && media > -1 && media < sends[1]!;
}
const strays = (sources: readonly Source[]) => sources.filter((s) => (s.rel === HTTP_MODULE ? !sendsAfterChecking(s.text) : (s.text.match(FETCH_CALL) ?? []).length > 0)).map((s) => s.rel);

const population: Source[] = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] })
    .map((file) => repoRelative(file))
    .filter((rel) => IMPORT_PATHS.some((re) => re.test(rel)))
    .map((rel) => ({ rel, text: codeOf(readFileSync(rel, 'utf8')) }));

describe("the PM module's import egress", () => {
    it('judges the provider files, the usecases, the library, the pages and the routes', () => {
        expect(IMPORT_PATHS.map((re) => population.some((s) => re.test(s.rel)))).toEqual(IMPORT_PATHS.map(() => true));
        expect(population.map((s) => s.rel)).toContain(HTTP_MODULE);
    });

    it('only the provider module fetches: once, inside its private send, after the origin check and the media check', () => {
        expect(strays(population)).toEqual([]);
    });

    it('the detector sees what it is for', () => {
        const GOOD = [
            'async function send(url, init) { return safeFetch(url, init); }',
            'export async function importRequest(url, init) { const k = importOriginOf(url); if (!k) throw 1; return send(url, init); }',
            "export async function downloadFromSource(url, h, t, m) { if (!importOriginOf(url)) throw 1; try { return await send(url, {}); } catch (e) { if (importOriginOf(e.location) !== 'media') throw 1; return send(e.location, {}); } }",
            "export async function fileSizeAtSource(url, h) { if (importOriginOf(url) !== 'linearFiles') throw 1; return send(url, h); }",
        ].join('\n');
        const at = (rel: string, text: string): Source[] => [{ rel, text }];
        expect(strays(at(HTTP_MODULE, GOOD))).toEqual([]);
        for (const bad of [
            GOOD.replace('const k = importOriginOf(url); if (!k) throw 1; return send(url, init);', 'const r = await send(url, init); importOriginOf(url); return r;'),
            GOOD.replace("if (importOriginOf(e.location) !== 'media') throw 1; ", ''),
            GOOD.replace('async function send', 'export async function send'),
            GOOD.replace("if (importOriginOf(url) !== 'linearFiles') throw 1; ", ''),
            `${GOOD}\nexport const again = () => fetch(u);`,
            '',
        ]) {
            expect(strays(at(HTTP_MODULE, bad))).toEqual([HTTP_MODULE]);
        }
        expect(['await fetch(u)', 'await safeFetch(u)', 'await resilientFetch(u)', 'const fetchImpl = f;'].map((t) => strays(at('src/lib/pm/import/adf.ts', t)).length)).toEqual([1, 1, 1, 0]);
    });
});
