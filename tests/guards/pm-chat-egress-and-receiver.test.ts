/**
 * SLACK IN THE PM MODULE: ONE WAY OUT, AND NOTHING READ BEFORE THE SIGNATURE
 * (Islestone module A38b; Islestone's guards `chat-egress` and
 * `chat-receiver-signature`, sub-phase 5.4a, same licensor; its ADR 0022 and
 * owner decision 698).
 *
 *   1. Two files fetch, once each, through Platform's `safeFetch`:
 *      `provider-http.ts`, after the address was checked against Slack's one
 *      origin and the closed list of methods, and `response-url.ts` (A38c), after
 *      the payload's address was held to Slack's one shape. No Slack SDK is a
 *      dependency.
 *   2. Under `/api/pm-chat` there are six routes. Each of the four receivers
 *      exports a POST alone, awaits its gate before its usecase and returns the
 *      gate's answer; the gate asks the switch, the limit, the capped body and
 *      the signature, in that order, before it parses anything. The two returns
 *      are GETs that go through `answerSlackCallback`.
 *   3. Every Slack route in the workspace's tree stands behind the switch.
 *   4. The bot token is read by two repository methods, a connected one's and a
 *      teardown's, and no log call names a token.
 *   5. What a person does in Slack (A38c) asks who they are here, then whether
 *      they may create, before it reads a choice, opens a form or creates.
 *
 *   6. `/islestone channel add` and `remove` (A38e) ask for the key before Slack is
 *      asked or a row is touched, and a post asks Slack about its channel first.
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
const ANSWER_MODULE = 'src/app-layer/integrations/providers/pm-chat/response-url.ts';
/** Each receiver, and the usecases it may call once admitted. */
const RECEIVERS: ReadonlyArray<[string, RegExp]> = [
    ['src/app/api/pm-chat/slack/commands/route.ts', /answerSlashCommand\s*\(/],
    ['src/app/api/pm-chat/slack/events/route.ts', /receiveSlackEvent\s*\(/],
    ['src/app/api/pm-chat/slack/interactions/route.ts', /openCreateFromMessage\s*\(/],
    ['src/app/api/pm-chat/slack/options/route.ts', /loadProjectChoices\s*\(/],
];
const ACTS_FILE = 'src/app-layer/usecases/pm/chat-create.ts';
/** What a person does in Slack, and the first thing it does as them. */
const ACTS: ReadonlyArray<[string, RegExp]> = [
    ['openCreateFromMessage', /\bopenForm\s*\(/],
    ['answerSlashCommand', /\bopenForm\s*\(/],
    ['loadProjectChoices', /\bchoicesInTx\s*\(/],
    ['submitCreateForm', /\bcreateInTurn\s*\(/],
];
const RETURNS = ['src/app/api/pm-chat/slack/callback/route.ts', 'src/app/api/pm-chat/slack/identity-callback/route.ts'];
const GATE = 'src/lib/pm/chat/http.ts';
const FETCH_CALL = /\b\w*fetch\s*\(/gi;
/** What the gate does, in the order it must do it. */
const GATE_STEPS = [/!isPmSlackAvailable\s*\(\s*\)/, /enforceRateLimit\s*\(/, /await\s+readCappedBody\s*\(/, /verifySlackSignature\s*\(/, /SLACK_SIGNATURE_REFUSED/, /new URLSearchParams\s*\(/, /JSON\.parse\s*\(/];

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
const checksBeforeAnswering = (text: string) => {
    const check = text.search(/if\s*\(\s*!isTrustedSlackResponseUrl\(responseUrl\)\s*\)\s*return false/);
    const send = text.indexOf('await safeFetch(responseUrl,');
    return check > -1 && check < send && (text.match(FETCH_CALL) ?? []).length === 1;
};
function outOfOrder(body: string, steps: readonly RegExp[] = GATE_STEPS): string[] {
    const bad: string[] = [];
    let last = -1;
    for (const step of steps) {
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

    it('two files send, once each, after the address was checked; no Slack SDK is installed', () => {
        expect(fetchCallers(population)).toEqual([HTTP_MODULE, ANSWER_MODULE]);
        expect(checksBeforeSending(textOf(HTTP_MODULE))).toBe(true);
        expect(checksBeforeAnswering(textOf(ANSWER_MODULE))).toBe(true);
        const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as Record<string, Record<string, string> | undefined>;
        const names = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
        expect(names.filter((n) => /^@slack\/|slack/i.test(n))).toEqual([]);
    });

    it.each(RECEIVERS)('%s is a POST alone, gated before its usecase', (rel, usecase) => {
        const source = readFileSync(rel, 'utf8');
        expect(methodsOf(source)).toEqual(['POST']);
        const body = codeOf(declarationOf(source, 'POST'));
        const [gateAt, usecaseAt] = [body.search(/await\s+acceptSlackRequest\s*\(/), body.search(usecase)];
        expect(gateAt).toBeGreaterThan(-1);
        expect(usecaseAt).toBeGreaterThan(gateAt);
        expect(body.slice(gateAt, usecaseAt)).toMatch(/if\s*\(\s*admitted\.answer\s*\)\s*return\s+admitted\.answer/);
        expect(body).not.toMatch(/\breq\.(?:json|text|formData|arrayBuffer|body)\b/);
    });

    it('there is no other route under the root, and the two returns are GETs through the shared checks', () => {
        const routes = population.filter((s) => s.rel.startsWith('src/app/api/pm-chat/')).map((s) => s.rel);
        expect(routes.sort()).toEqual([...RETURNS, ...RECEIVERS.map(([rel]) => rel)].sort());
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
        const others = population.filter((s) => s.rel.endsWith('/route.ts') && !RECEIVERS.some(([rel]) => rel === s.rel));
        expect(others.flatMap((s) => methodsOf(s.text)).length).toBeGreaterThanOrEqual(11);
        expect(outsideTheSwitch(others)).toEqual([]);
    });

    it.each(ACTS)('%s asks who acts, then whether they may, before anything else', (name, act) => {
        const body = codeOf(functionBodyOf(readFileSync(ACTS_FILE, 'utf8'), name));
        expect(outOfOrder(body, [/await\s+resolveSlackActor\s*\(/, /await\s+mayCreate\s*\(/, act])).toEqual([]);
    });

    it('a channel is added, removed and posted to only after its checks', () => {
        const channels = readFileSync('src/app-layer/usecases/pm/chat-channel.ts', 'utf8');
        const key = /await\s+assertCanManageChatConnections\s*\(/;
        expect(outOfOrder(codeOf(functionBodyOf(channels, 'addChannelFromSlack')), [key, /CHANNEL_ID\.test\s*\(/, /await\s+slackChannelInfo\s*\(/, /info\.state === 'shared'/, /!info\.isMember/, /createChannel\s*\(/])).toEqual([]);
        expect(outOfOrder(codeOf(functionBodyOf(channels, 'removeChannelFromSlack')), [key, /channelInSlack\s*\(/, /removeInTx\s*\(/])).toEqual([]);
        const post = readFileSync('src/app-layer/usecases/pm/chat-channel-post.ts', 'utf8');
        expect(outOfOrder(codeOf(functionBodyOf(post, 'send')), [/await\s+slackChannelInfo\s*\(/, /info\.state === 'shared'/, /!info\.isMember/, /await\s+postToSlackChannel\s*\(/])).toEqual([]);
        expect(population.filter((s) => /\bpostToSlackChannel\s*\(/.test(s.text)).map((s) => s.rel).sort()).toEqual(['src/app-layer/integrations/providers/pm-chat/slack.ts', 'src/app-layer/usecases/pm/chat-channel-post.ts']);
    });

    it('two repository methods read the bot token, and no log call names one', () => {
        const repository = population.find((s) => s.rel.startsWith('src/app-layer/repositories/pm/Chat'))!;
        expect(repository.text.match(/tokenEncrypted: true/g)).toHaveLength(2);
        expect(braceBlockAfter(repository.text, 'static async connectedTokenOf\\([^)]*\\)[^{]*')).toContain('tokenEncrypted: true');
        expect(braceBlockAfter(repository.text, 'static async teardownTokenOf\\([^)]*\\)[^{]*')).toContain('tokenEncrypted: true');
        expect(tokenLoggers(population)).toEqual([]);
    });

    it('the detectors see what they are for', () => {
        const at = (text: string): Source[] => [{ rel: 'x.ts', text }];
        expect(['await fetch(u)', 'await safeFetch(u)', 'const fetchImpl = f;'].map((t) => fetchCallers(at(t)).length)).toEqual([1, 1, 0]);
        const check = 'if (!slackUrlAllowed(url)) throw new Error();';
        expect([`${check}\nawait safeFetch(url, {});`, `await safeFetch(url, {});\n${check}`, `${check}\nawait safeFetch(url, {});\nawait fetch(v);`, 'await safeFetch(url, {});'].map(checksBeforeSending)).toEqual([true, false, false, false]);
        const pin = 'if (!isTrustedSlackResponseUrl(responseUrl)) return false;';
        expect([`${pin}\nawait safeFetch(responseUrl, {});`, `await safeFetch(responseUrl, {});\n${pin}`, 'await safeFetch(responseUrl, {});'].map(checksBeforeAnswering)).toEqual([true, false, false]);
        const good = 'if (!isPmSlackAvailable()) return; enforceRateLimit(r); await readCappedBody(r); verifySlackSignature({}); throw SLACK_SIGNATURE_REFUSED; new URLSearchParams(b); JSON.parse(b);';
        expect(outOfOrder(good)).toEqual([]);
        expect(outOfOrder(good.replace('verifySlackSignature({});', '').replace('JSON.parse(b);', 'JSON.parse(b); verifySlackSignature({});'))).not.toEqual([]);
        expect(outOfOrder(good.replace('enforceRateLimit(r);', ''))).not.toEqual([]);
        expect(outsideTheSwitch(at('export const GET = withApiErrorHandling(\n    requirePermission('))).toEqual(['x.ts GET']);
        expect(outsideTheSwitch(at('export const GET = withApiErrorHandling(\n    whenSlackOpen('))).toEqual([]);
        expect(["logger.info('x', { token: install.botToken });", "logger.info('x', { scopeCount: 1 });"].map((t) => tokenLoggers(at(t)).length)).toEqual([1, 0]);
    });
});
