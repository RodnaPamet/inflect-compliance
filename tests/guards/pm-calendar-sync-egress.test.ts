/**
 * THE PM MODULE'S CALENDAR SYNC HAS ONE WAY OUT, AND NOTHING REVOKES A GRANT
 * (Islestone module A18a; Islestone's guard `calendar-sync-egress`, sub-phase
 * 3.3b, same licensor; its ADR 0011 §6 and owner decision 236).
 *
 *   1. Every request goes through `provider-http.ts`, which builds Platform's
 *      `createCalendarSend` once and asks `providerUrlAllowed` before each send;
 *      the OAuth calls are Platform's token client's. One other file names a
 *      fetch: `provider-next-link.ts` follows the page link Graph wrote (A18b),
 *      after `nextLinkAllowed` and over Platform's `safeFetch`. So nothing
 *      reaches a host a provider or a person chose.
 *   2. No calendar file, the module's or Platform's, names a revoke endpoint:
 *      one Google app serves sign-in and the one calendar connection of every
 *      workspace (owner decisions 236 and 825), so revoking a token may withdraw
 *      the person's whole grant. Tokens are destroyed locally.
 *   3. The flow stays outside the sign-in library: no value import of
 *      `next-auth`.
 *
 * The population comes from git; the detectors prove themselves against
 * planted sources.
 */
import { readFileSync } from 'node:fs';

import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';

const CALENDAR_PATHS = [
    /^src\/app-layer\/integrations\/providers\/pm-calendar\//,
    /^src\/app-layer\/usecases\/pm\/calendar-/,
    /^src\/app-layer\/repositories\/pm\/CalendarSync/,
    /^src\/lib\/pm\/calendar-sync\//,
    /^src\/app\/api\/t\/\[tenantSlug\]\/pm\/calendar-sync\//,
];
/** Platform's own calendar connection, which the module's feed runs on. */
const PLATFORM_CALENDAR_PATHS = [
    /^src\/app-layer\/integrations\/providers\/calendar\//,
    /^src\/app-layer\/usecases\/(?:user-)?calendar-/,
    /^src\/app-layer\/jobs\/calendar-push/,
    /^src\/app\/api\/integrations\/calendar\//,
];
const HTTP_MODULE = 'src/app-layer/integrations/providers/pm-calendar/provider-http.ts';
const NEXT_LINK_MODULE = 'src/app-layer/integrations/providers/pm-calendar/provider-next-link.ts';
const FETCH_CALL = /\b\w*fetch\s*\(/gi;
const REVOKE = /https?:\/\/[^\s'"`]*\/revoke\b/;
const NEXT_AUTH = /^import\s+(?!type\b)[^;]*from\s+'(?:next-auth|@next-auth\/[^']+)/m;

interface Source {
    rel: string;
    text: string;
}

const fetchCallers = (sources: readonly Source[]) => sources.filter((s) => (s.text.match(FETCH_CALL) ?? []).length > 0).map((s) => s.rel);
const revokers = (sources: readonly Source[]) => sources.filter((s) => REVOKE.test(s.text)).map((s) => s.rel);
const signInImporters = (sources: readonly Source[]) => sources.filter((s) => NEXT_AUTH.test(s.text)).map((s) => s.rel);
/** Who builds the transport, and whether the one that may asks the origin before it sends. */
const senders = (sources: readonly Source[]) => sources.filter((s) => s.text.includes('createCalendarSend(')).map((s) => s.rel);
const checksBeforeSending = (text: string) => {
    const check = text.indexOf('if (!providerUrlAllowed(provider, url)) throw');
    const send = text.indexOf('await send(');
    return check > -1 && check < send && text.split('await send(').length === 2;
};
/** Whether the page link's one fetch is `safeFetch`, and its one request comes after the origin check. */
const followsSafely = (text: string) => {
    const check = text.indexOf('if (!nextLinkAllowed(url)) throw');
    const request = text.indexOf("request('GET', url)");
    return (text.match(FETCH_CALL) ?? []).join() === 'safeFetch(' && check > -1 && check < request && text.split('request(').length === 2;
};

const under = (paths: readonly RegExp[]): Source[] =>
    repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] })
        .map((file) => repoRelative(file))
        .filter((rel) => paths.some((re) => re.test(rel)))
        .map((rel) => ({ rel, text: codeOf(readFileSync(rel, 'utf8')) }));
const population = under(CALENDAR_PATHS);
const platform = under(PLATFORM_CALENDAR_PATHS);

describe("the PM module's calendar sync egress", () => {
    it('judges the provider files, the usecases, the library and the routes', () => {
        const kinds = CALENDAR_PATHS.map((re) => population.filter((s) => re.test(s.rel)).length > 0);
        expect(kinds).toEqual(CALENDAR_PATHS.map(() => true));
        expect(PLATFORM_CALENDAR_PATHS.filter((re) => !platform.some((s) => re.test(s.rel)))).toEqual([]);
    });

    it('one file builds the transport and checks the origin before each send; one follows a page link, pinned and through safeFetch', () => {
        expect(fetchCallers(population)).toEqual([NEXT_LINK_MODULE]);
        expect(followsSafely(population.find((s) => s.rel === NEXT_LINK_MODULE)!.text)).toBe(true);
        expect(senders(population)).toEqual([HTTP_MODULE]);
        expect(checksBeforeSending(population.find((s) => s.rel === HTTP_MODULE)!.text)).toBe(true);
    });

    it('none revokes a grant, and none takes part in sign-in', () => {
        expect(revokers([...population, ...platform])).toEqual([]);
        expect(signInImporters(population)).toEqual([]);
    });

    it('the detectors see what they are for', () => {
        const at = (text: string): Source[] => [{ rel: 'x.ts', text }];
        expect(['await fetch(u)', 'await safeFetch(u)', 'await resilientFetch (u)', 'const fetchImpl = f;'].map((t) => fetchCallers(at(t)).length)).toEqual([1, 1, 1, 0]);
        expect(["p('https://oauth2.googleapis.com/revoke')", "p('https://oauth2.googleapis.com/token')"].map((t) => revokers(at(t)).length)).toEqual([1, 0]);
        expect(["import { x } from 'next-auth';", "import type { Session } from 'next-auth';"].map((t) => signInImporters(at(t)).length)).toEqual([1, 0]);
        const check = 'if (!providerUrlAllowed(provider, url)) throw new Error();';
        expect([`${check}\nawait send(u);`, `await send(u);\n${check}`, `${check}\nawait send(u);\nawait send(v);`, 'await send(u);'].map(checksBeforeSending)).toEqual([true, false, false, false]);
        const link = "if (!nextLinkAllowed(url)) throw new E(); return request('GET', url);";
        expect([`safeFetch(u); ${link}`, `fetch(u); ${link}`, "safeFetch(u); return request('GET', url);"].map(followsSafely)).toEqual([true, false, false]);
    });
});
