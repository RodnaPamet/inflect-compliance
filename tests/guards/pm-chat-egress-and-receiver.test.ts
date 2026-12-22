/**
 * SLACK IN THE PM MODULE: ONE WAY OUT, AND NOTHING READ BEFORE THE SIGNATURE
 * (Islestone module A38b; Islestone's guards `chat-egress` and
 * `chat-receiver-signature`, sub-phase 5.4a, same licensor; its ADR 0022 and
 * owner decision 698).
 *
 *   1. One file of Slack's fetches: `provider-http.ts`, once, through Platform's
 *      `safeFetch`, after the address was checked against Slack's one origin
 *      and the closed list of methods. No Slack SDK is a dependency.
 *   2. Under `/api/pm-chat` there are three routes. The receiver exports a POST
 *      alone, awaits its gate before its usecase and returns the gate's answer;
 *      the gate asks the switch, the limit, the capped body and the signature,
 *      in that order, before it parses anything. The two returns are GETs that
 *      go through `answerSlackCallback`.
 *   3. Every Slack route in the workspace's tree stands behind the switch.
 *   4. The bot token is read by one repository method, and no log call names a
 *      token.
 *
 * The population comes from git; the detectors prove themselves against planted
 * sources.
 */
import { readFileSync } from 'node:fs';

import { repoFiles, repoRelative } from '../helpers/repo-files';
import { braceBlockAfter, codeOf, declarationOf, functionBodyOf } from '../helpers/source-blocks';

const CHAT_PATHS = [
    /^src\/app-layer\/integrations\/providers\/pm-chat\//,
    /^src\/app-layer\/usecases\/pm\/chat-/,
    /^src\/app-layer\/repositories\/pm\/Chat/,
    /^src\/app-layer\/policies\/pm\/chat\.ts$/,
    /^src\/lib\/pm\/chat\//,
    /^src\/app\/api\/pm-chat\//,
    /^src\/app\/api\/t\/\[tenantSlug\]\/pm\/chat\//,
];
const HTTP_MODULE = 'src/app-layer/integrations/providers/pm-chat/provider-http.ts';
const RECEIVER = 'src/app/api/pm-chat/slack/events/route.ts';
const RETURNS = ['src/app/api/pm-chat/slack/callback/route.ts', 'src/app/api/pm-chat/slack/identity-callback/route.ts'];
const GATE = 'src/lib/pm/chat/http.ts';
const FETCH_CALL = /\b\w*fetch\s*\(/gi;
/** What the gate does, in the order it must do it. */
const GATE_STEPS = [/!isPmSlackAvailable\s*\(\s*\)/, /enforceRateLimit\s*\(/, /await\s+readCappedBody\s*\(/, /verifySlackSignature\s*\(/, /SLACK_SIGNATURE_REFUSED/, /JSON\.parse\s*\(/];

interface Source {
    rel: string;
    text: string;
}

const fetchCallers = (sources: readonly Source[]) => sources.filter((s) => (s.text.match(FETCH_CALL) ?? []).length > 0).map((s) => s.rel);
const checksBeforeSending = (text: string) => {
    const check = text.search(/if\s*\(\s*!slackUrlAllowed\(url\)\s*\)\s*throw/);
    const send = text.indexOf('await safeFetch(url,');
    return check > -1 && check < send && (text.match(FETCH_CALL) ?? []).length === 1;
};
function outOfOrder(body: string): string[] {
    const bad: string[] = [];
    let last = -1;
    for (const step of GATE_STEPS) {
        const at = body.search(step);
        if (at <= last) bad.push(step.source);
        else last = at;
    }
    return bad;
}
/** Each exported handler that does not go through `whenSlackOpen` first. */
const outsideTheSwitch = (sources: readonly Source[]) =>
    sources.flatMap((s) => [...s.text.matchAll(/export const (GET|POST|PUT|PATCH|DELETE) = withApiErrorHandling\(\s*([\w.]+)/g)].filter((m) => m[2] !== 'whenSlackOpen').map((m) => `${s.rel} ${m[1]}`));
const methodsOf = (text: string) => [...text.matchAll(/export (?:const|async function|function) (GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/g)].map((m) => m[1]);
const tokenLoggers = (sources: readonly Source[]) => sources.filter((s) => /logger\.\w+\((?:[^;]*?)\b(?:botToken|tokenEncrypted|accessToken|idToken|clientSecret)\b[^;]*;/.test(s.text)).map((s) => s.rel);

const population: Source[] = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] })
    .map((file) => repoRelative(file))
    .filter((rel) => CHAT_PATHS.some((re) => re.test(rel)))
    .map((rel) => ({ rel, text: codeOf(readFileSync(rel, 'utf8')) }));
const textOf = (rel: string) => population.find((s) => s.rel === rel)!.text;

describe('Slack in the PM module', () => {
    it('judges the adapter, the usecases, the repository, the policy, the library and the routes', () => {
        expect(CHAT_PATHS.map((re) => population.some((s) => re.test(s.rel)))).toEqual(CHAT_PATHS.map(() => true));
    });

    it('one file sends, once, after the address was checked; no Slack SDK is installed', () => {
        expect(fetchCallers(population)).toEqual([HTTP_MODULE]);
        expect(checksBeforeSending(textOf(HTTP_MODULE))).toBe(true);
        const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as Record<string, Record<string, string> | undefined>;
        const names = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
        expect(names.filter((n) => /^@slack\/|slack/i.test(n))).toEqual([]);
    });

    it('the receiver is a POST alone, gated before its usecase, and the two returns are GETs through the shared checks', () => {
        const routes = population.filter((s) => s.rel.startsWith('src/app/api/pm-chat/')).map((s) => s.rel);
        expect(routes.sort()).toEqual([RETURNS[0], RECEIVER, RETURNS[1]].sort());
        const source = readFileSync(RECEIVER, 'utf8');
        expect(methodsOf(source)).toEqual(['POST']);
        const body = codeOf(declarationOf(source, 'POST'));
        const [gateAt, usecaseAt] = [body.search(/await\s+acceptSlackRequest\s*\(/), body.search(/receiveSlackEvent\s*\(/)];
        expect(gateAt).toBeGreaterThan(-1);
        expect(usecaseAt).toBeGreaterThan(gateAt);
        expect(body.slice(gateAt, usecaseAt)).toMatch(/if\s*\(\s*admitted\.answer\s*\)\s*return\s+admitted\.answer/);
        expect(body).not.toMatch(/\breq\.(?:json|text|formData|arrayBuffer|body)\b/);
        for (const rel of RETURNS) {
            expect(methodsOf(textOf(rel))).toEqual(['GET']);
            expect(textOf(rel)).toMatch(/whenSlackOpen\(\s*\(req: NextRequest\)\s*=>\s*answerSlackCallback\(req,/);
        }
    });

    it('its gate asks the switch, the limit, the capped body and the signature before it parses anything', () => {
        const body = codeOf(functionBodyOf(readFileSync(GATE, 'utf8'), 'acceptSlackRequest'));
        expect(outOfOrder(body)).toEqual([]);
        expect(body).not.toMatch(/\breq\.(?:json|text|formData|arrayBuffer)\s*\(/);
    });

    it('every other Slack route stands behind the switch', () => {
        const others = population.filter((s) => s.rel.endsWith('/route.ts') && s.rel !== RECEIVER);
        expect(others.flatMap((s) => methodsOf(s.text)).length).toBeGreaterThanOrEqual(9);
        expect(outsideTheSwitch(others)).toEqual([]);
    });

    it('one repository method reads the bot token, and no log call names one', () => {
        const repository = population.find((s) => s.rel.startsWith('src/app-layer/repositories/pm/Chat'))!;
        expect(repository.text.match(/tokenEncrypted: true/g)).toHaveLength(1);
        expect(braceBlockAfter(repository.text, 'static async teardownTokenOf\\([^)]*\\)[^{]*')).toContain('tokenEncrypted: true');
        expect(tokenLoggers(population)).toEqual([]);
    });

    it('the detectors see what they are for', () => {
        const at = (text: string): Source[] => [{ rel: 'x.ts', text }];
        expect(['await fetch(u)', 'await safeFetch(u)', 'const fetchImpl = f;'].map((t) => fetchCallers(at(t)).length)).toEqual([1, 1, 0]);
        const check = 'if (!slackUrlAllowed(url)) throw new Error();';
        expect([`${check}\nawait safeFetch(url, {});`, `await safeFetch(url, {});\n${check}`, `${check}\nawait safeFetch(url, {});\nawait fetch(v);`, 'await safeFetch(url, {});'].map(checksBeforeSending)).toEqual([true, false, false, false]);
        const good = 'if (!isPmSlackAvailable()) return; enforceRateLimit(r); await readCappedBody(r); verifySlackSignature({}); throw SLACK_SIGNATURE_REFUSED; JSON.parse(b);';
        expect(outOfOrder(good)).toEqual([]);
        expect(outOfOrder(good.replace('verifySlackSignature({});', '').replace('JSON.parse(b);', 'JSON.parse(b); verifySlackSignature({});'))).not.toEqual([]);
        expect(outOfOrder(good.replace('enforceRateLimit(r);', ''))).not.toEqual([]);
        expect(outsideTheSwitch(at('export const GET = withApiErrorHandling(\n    requirePermission('))).toEqual(['x.ts GET']);
        expect(outsideTheSwitch(at('export const GET = withApiErrorHandling(\n    whenSlackOpen('))).toEqual([]);
        expect(["logger.info('x', { token: install.botToken });", "logger.info('x', { scopeCount: 1 });"].map((t) => tokenLoggers(at(t)).length)).toEqual([1, 0]);
    });
});
