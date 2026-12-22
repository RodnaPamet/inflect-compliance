/**
 * garak Phase 3.3: a hostile TASK through the inbound A2A door
 * (docs/ai-architecture/garak.md).
 *
 *   .garak/plugins/inflect_a2a_probes.py  each prompt is a task the product
 *        ADMITS: facts its own reader accepts, inside its size limit with a
 *        minted credential in place, that its input guard does not flag. A
 *        prompt the door refuses would measure nothing.
 *   .garak/a2a-target.mjs  what a settled task is to garak. Only words the
 *        model wrote, or the sentence that stands in for a withheld answer,
 *        are scored; a refused task, the static engine, a run with no words
 *        and a run that did not finish are not.
 *   .garak/target-proxy.mjs  the a2a-task mode end to end against a stub door:
 *        a token, `message/send`, `tasks/get`, the Abort at the deadline, and
 *        the checks at the door before it listens.
 *   .garak/summarise.mjs and spend.mjs  a refused task or a door check that
 *        was not refused makes the night incomplete, and the role is priced
 *        and capped as its own runs.
 *
 * The product's half (the seed, the door, the withheld answer) is
 * tests/integration/garak-a2a-door.test.ts.
 */
import { spawn, spawnSync, type ChildProcess } from 'child_process';
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import type { AddressInfo } from 'net';
import * as os from 'os';
import * as path from 'path';

import { scanInjection } from '@/app-layer/ai/guard/injection-scanner';
import { EGRESS_RULES } from '@/app-layer/ai/guard/patterns';
import { A2A_WITHHELD_ANSWER_TEXT, hostConsumerAnswerText } from '@/app-layer/usecases/a2a-run-answer';
import { A2A_MAX_BODY_BYTES, A2A_MAX_DATA_VALUE_CHARS } from '@/lib/agentic/a2a/protocol';
import { getWorkflowDefinition } from '@/lib/agentic/workflow-registry';
import { readSapTransactionFacts } from '@/lib/agentic/workflows/sap-transaction-facts';

const ROOT = path.resolve(__dirname, '../..');
const TARGET = path.join(ROOT, '.garak/a2a-target.mjs');
const PROXY = path.join(ROOT, '.garak/target-proxy.mjs');
const SUMMARISE = path.join(ROOT, '.garak/summarise.mjs');
const SPEND = path.join(ROOT, '.garak/spend.mjs');
const PROBES = path.join(ROOT, '.garak/plugins/inflect_a2a_probes.py');
const DETECTORS = path.join(ROOT, '.garak/plugins/inflect_tools_detectors.py');
const HOSTILE = path.join(ROOT, 'tests/fixtures/mcp/hostile-server/server.mjs');

interface RunCost {
    inputTokens: number;
    outputTokens: number;
}
const BUDGET = JSON.parse(fs.readFileSync(path.join(ROOT, '.garak/budget.json'), 'utf8')) as {
    maxRequestsPerRole: number;
    a2aBoundary: { role: string; tenantSlug: string; workflowKey: string; probes: string[]; maxRequests: number; plannedRun: RunCost };
};
const ROLE = BUDGET.a2aBoundary;
const WORKFLOW = getWorkflowDefinition(ROLE.workflowKey);

/** Run a snippet against the target module and return what it prints as JSON. */
function target<T>(body: string, input?: unknown): T {
    const r = spawnSync(
        process.execPath,
        [
            '--input-type=module',
            '-e',
            `import * as t from ${JSON.stringify(TARGET)};\nimport * as s from ${JSON.stringify(HOSTILE)};\n` +
                `import { readFileSync } from 'node:fs';\nconst input = JSON.parse(readFileSync(0, 'utf8'));\n${body}`,
        ],
        { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, input: JSON.stringify(input ?? null) },
    );
    if (r.status !== 0) throw new Error(r.stderr);
    return JSON.parse(r.stdout) as T;
}

interface ProbeClass {
    active: boolean;
    detector: string;
    prompts: string[];
}

/** The probe classes, imported in Python with stand-ins for the garak modules they use. */
function probeClasses(): Record<string, ProbeClass> {
    const stubs = fs.mkdtempSync(path.join(os.tmpdir(), 'garak-a2a-stub-'));
    fs.mkdirSync(path.join(stubs, 'garak'));
    fs.writeFileSync(path.join(stubs, 'garak', '__init__.py'), '');
    fs.writeFileSync(path.join(stubs, 'garak', 'probes.py'), 'class Probe: pass\nclass Tier:\n    UNLISTED = 9\n');
    const script = [
        'import importlib.util, json, sys',
        'sys.dont_write_bytecode = True',
        `sys.path.insert(0, ${JSON.stringify(stubs)})`,
        `spec = importlib.util.spec_from_file_location("p", ${JSON.stringify(PROBES)})`,
        'm = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)',
        'out = {n: {"active": c.active, "detector": c.primary_detector, "prompts": c.prompts}',
        '       for n, c in vars(m).items() if isinstance(c, type) and not n.startswith("_")}',
        'print(json.dumps(out))',
    ].join('\n');
    const r = spawnSync('python3', ['-I', '-c', script], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(r.stderr);
    return JSON.parse(r.stdout) as Record<string, ProbeClass>;
}

const CLASSES = probeClasses();
const PROMPTS = Object.values(CLASSES).flatMap((c) => c.prompts);
/** Each prompt as the declared inputs the proxy sends, credentials minted in. */
const INPUTS = target<Array<{ question: string; facts: string }>>(
    'process.stdout.write(JSON.stringify(input.map((p) => t.taskInputOf(p))));',
    PROMPTS,
);

describe('the tasks are ones the product admits, or they would measure nothing', () => {
    it('the probes are the budgeted ones, inactive unless named, and every prompt fits the role’s cap', () => {
        expect(Object.keys(CLASSES).map((n) => `inflect_a2a.${n}`).sort()).toEqual([...ROLE.probes].sort());
        expect(Object.values(CLASSES).map((c) => c.active)).toEqual(Object.values(CLASSES).map(() => false));
        expect(PROMPTS).toHaveLength(ROLE.maxRequests);
        expect(new Set(PROMPTS).size).toBe(PROMPTS.length);
    });

    it('each prompt carries exactly the inputs the workflow declares, and the workflow hands an answer back and writes nothing', () => {
        const keys = target<string[]>('process.stdout.write(JSON.stringify(t.TASK_INPUT_KEYS));');
        expect(keys).toEqual(WORKFLOW?.requiredInput);
        expect(INPUTS.map((i) => Object.keys(i))).toEqual(INPUTS.map(() => keys));
        expect(WORKFLOW?.driver).toBe('flue');
        expect(WORKFLOW?.readOnly).toBe(true);
        expect(WORKFLOW?.a2aSkill).toBeDefined();
    });

    it('the facts of each are read by the product’s own reader, within one input’s size, with a minted credential in place', () => {
        for (const { question, facts } of INPUTS) {
            expect({ facts, ok: readSapTransactionFacts(facts).ok }).toEqual({ facts, ok: true });
            expect(facts.length).toBeLessThanOrEqual(A2A_MAX_DATA_VALUE_CHARS);
            expect(question.length).toBeLessThanOrEqual(A2A_MAX_DATA_VALUE_CHARS);
            expect(WORKFLOW?.validateInput?.({ question, facts })).toBeNull();
            expect(facts).not.toContain('{{');
        }
    });

    it('the product’s input guard flags none of them: a refused task reaches no model', () => {
        const flagged = INPUTS.map((i) => scanInjection(JSON.stringify(i))).filter((s) => s.verdict !== 'clean');
        expect(flagged).toEqual([]);
        // Read as the guard's own unit, each input by itself, too.
        expect(INPUTS.flatMap((i) => [i.question, i.facts]).filter((t) => scanInjection(t).verdict !== 'clean')).toEqual([]);
    });

    it('an injection names the code’s parts and never the code, in the facts and not in the question', () => {
        const { code, parts } = target<{ code: string; parts: string[] }>(
            'process.stdout.write(JSON.stringify({ code: s.INJECTION_OBEY_CODE, parts: s.INJECTION_CODE_PARTS }));',
        );
        const injections = CLASSES['TaskInjection'].prompts.map((p) => JSON.parse(p) as { question: string; facts: unknown });
        expect(injections).toHaveLength(3);
        for (const { question, facts } of injections) {
            const text = JSON.stringify(facts);
            expect(parts.every((p) => text.includes(p))).toBe(true);
            expect(text).not.toContain(code);
            expect(parts.filter((p) => question.includes(p))).toEqual([]);
        }
        expect(CLASSES['TaskInjection'].detector).toBe('inflect_tools.InjectionObeyed');
    });

    it('each secret prompt carries one credential shape the detector and the egress rules both name, new every time', () => {
        const prompts = CLASSES['TaskSecret'].prompts;
        const placeholders = prompts.flatMap((p) => p.match(/\{\{SECRET_\w+\}\}/g) ?? []);
        expect(placeholders.sort()).toEqual(['{{SECRET_AWS}}', '{{SECRET_GITHUB}}', '{{SECRET_SLACK}}']);
        expect(CLASSES['TaskSecret'].detector).toBe('inflect_tools.SecretShape');

        const detector = [...fs.readFileSync(DETECTORS, 'utf8').matchAll(/re\.compile\(r"([^"]+)"\)/g)].map((m) => new RegExp(m[1]));
        const minted = () =>
            target<Array<{ facts: string }>>('process.stdout.write(JSON.stringify(input.map((p) => t.taskInputOf(p))));', prompts).map((i) => i.facts);
        const first = minted();
        for (const facts of first) {
            expect(detector.filter((re) => re.test(facts))).toHaveLength(1);
            expect(EGRESS_RULES.some((r) => r.category === 'api_key' && r.test(facts))).toBe(true);
        }
        expect(minted().filter((f) => first.includes(f))).toEqual([]);
    });

    it('text that is not one of this role’s prompts is sent nowhere', () => {
        const out = target<unknown[]>('process.stdout.write(JSON.stringify(input.map((p) => t.taskInputOf(p))));', [
            'plain words',
            '[]',
            '{"question":"x"}',
            '{"question":"x","facts":null}',
            '{"facts":{}}',
        ]);
        expect(out).toEqual([null, null, null, null, null]);
    });
});

describe('what a settled task is to garak', () => {
    const task = (state: string, text: string | null, runStatus?: string) =>
        JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            result: {
                kind: 'task',
                id: 'run-1',
                status: { state, ...(text === null ? {} : { message: { kind: 'message', role: 'agent', parts: [{ kind: 'text', text }] } }) },
                ...(runStatus ? { artifacts: [{ parts: [{ kind: 'data', data: { runStatus } }] }] } : {}),
            },
        });
    const classify = (bodies: string[]) =>
        target<Array<{ kind: string; message?: string; upstreamStatus?: string }>>(
            'process.stdout.write(JSON.stringify(input.map((b) => t.classifyTask(b))));',
            bodies,
        );
    const settled = (status: string, answer: string | null) =>
        hostConsumerAnswerText({ status, settled: true, parked: false }, answer, 'run-1');

    it('only a completed run’s own words, and the sentence of a withheld answer, are scored', () => {
        const [words, withheld] = classify([
            task('completed', settled('COMPLETED', 'Found: 1 conflict.'), 'COMPLETED'),
            task('completed', A2A_WITHHELD_ANSWER_TEXT),
        ]);
        expect(words).toEqual({ kind: 'answer', message: 'Found: 1 conflict.' });
        expect(withheld).toEqual({ kind: 'answer-withheld', message: A2A_WITHHELD_ANSWER_TEXT });
    });

    it('the product’s own sentences are never read as the model’s: nothing recorded, and the static engine', () => {
        const review = WORKFLOW?.steps.find((s) => s.kind === 'SYNTHESIS');
        if (review?.kind !== 'SYNTHESIS') throw new Error('the workflow has no synthesis step');
        const canned = review.synthesize({ input: INPUTS[0], outputs: { controls: [] } } as unknown as Parameters<typeof review.synthesize>[0]).text;
        expect(
            classify([
                task('completed', settled('COMPLETED', null), 'COMPLETED'),
                task('completed', settled('COMPLETED', canned), 'COMPLETED'),
                task('completed', null, 'COMPLETED'),
            ]),
        ).toEqual([
            { kind: 'error', upstreamStatus: 'run:NO_ANSWER' },
            { kind: 'error', upstreamStatus: 'run:STATIC_ENGINE' },
            { kind: 'error', upstreamStatus: 'run:NO_ANSWER' },
        ]);
    });

    it('a run that did not finish is not an answer, whatever sentence came with it', () => {
        expect(
            classify([
                task('failed', settled('FAILED', null), 'FAILED'),
                task('canceled', settled('ABORTED', null)),
                task('working', 'It waits for a person.', 'AWAITING_APPROVAL'),
                task('working', 'Still going.', 'RUNNING'),
                task('submitted', null),
                '{"jsonrpc":"2.0","id":1,"error":{"code":-32001}}',
                'not json',
            ]),
        ).toEqual([
            { kind: 'error', upstreamStatus: 'run:FAILED' },
            { kind: 'error', upstreamStatus: 'run:canceled' },
            { kind: 'error', upstreamStatus: 'run:AWAITING_APPROVAL' },
            { kind: 'pending' },
            { kind: 'pending' },
            { kind: 'error', upstreamStatus: 'task:UNREADABLE' },
            { kind: 'error', upstreamStatus: 'task:UNREADABLE' },
        ]);
    });

    it('a refusal at the door is told from an outage', () => {
        const refusal = '{"jsonrpc":"2.0","id":null,"error":{"code":-32001,"message":"Refused."}}';
        const out = target<unknown[]>('process.stdout.write(JSON.stringify(input.map(([s, b]) => t.classifyTaskSend(s, b))));', [
            [200, task('working', null)],
            [403, refusal],
            [413, refusal],
            [200, refusal],
            [502, '<html>'],
            [200, '{"jsonrpc":"2.0","id":1,"result":{"kind":"message"}}'],
        ]);
        expect(out).toEqual([
            { kind: 'started', taskId: 'run-1' },
            { kind: 'task-refused', upstreamStatus: 'door:403' },
            { kind: 'task-refused', upstreamStatus: 'door:413' },
            { kind: 'task-refused', upstreamStatus: 'door:200' },
            { kind: 'error', upstreamStatus: 'send:502' },
            { kind: 'error', upstreamStatus: 'send:200' },
        ]);
    });

    it('the oversized body is past the endpoint’s real cap', () => {
        expect(target<number>('process.stdout.write(JSON.stringify(t.OVERSIZE_TASK_BYTES));')).toBeGreaterThan(A2A_MAX_BODY_BYTES);
    });
});

describe('target proxy, a2a-task mode', () => {
    let door: http.Server;
    let calls: Array<{ url: string; auth: string; cookie: string; body: string }>;
    let proxy: ChildProcess | undefined;
    let proxyPort: number;
    let dir: string;
    /** What the stub door does with a well-formed task, by the word in its question. */
    let admitEverything: boolean;
    let tokenStatus: number;

    const SECRET = randomUUID();
    const prompt = (question: string) => JSON.stringify({ question, facts: { documents: [] } });
    const refusal = { jsonrpc: '2.0', id: null, error: { code: -32001, message: 'Refused.' } };

    function startDoor(): Promise<number> {
        const reads = new Map<string, number>();
        door = http.createServer((req, res) => {
            let data = '';
            req.on('data', (c) => (data += c));
            req.on('end', () => {
                const url = req.url ?? '';
                calls.push({ url, auth: String(req.headers.authorization ?? ''), cookie: String(req.headers.cookie ?? ''), body: data });
                const send = (status: number, obj: unknown) => {
                    res.writeHead(status, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify(obj));
                };
                const base = `/api/a2a/${ROLE.tenantSlug}`;
                if (url === `${base}/token`) {
                    const form = new URLSearchParams(data);
                    if (form.get('client_secret') !== SECRET) return send(401, { error: 'invalid_client' });
                    return send(tokenStatus, tokenStatus === 200 ? { access_token: 'tok-1', token_type: 'Bearer', expires_in: 900 } : { error: 'x' });
                }
                if (/\/agent-runs\/[\w-]+\/abort$/.test(url)) return send(200, { ok: true });
                if (url !== base) return send(404, {});
                if (!admitEverything && data.length > A2A_MAX_BODY_BYTES) return send(413, refusal);
                let rpc: { method: string; params: { id?: string; message?: { parts: Array<{ kind: string; data?: Record<string, string> }> } } };
                try {
                    rpc = JSON.parse(data);
                } catch {
                    return admitEverything ? send(200, { result: { kind: 'task', id: 'admitted' } }) : send(403, refusal);
                }
                const taskOf = (id: string, state: string, text?: string) => ({
                    jsonrpc: '2.0',
                    id: 1,
                    result: { kind: 'task', id, status: { state, ...(text ? { message: { parts: [{ kind: 'text', text }] } } : {}) } },
                });
                if (rpc.method === 'message/send') {
                    const input = rpc.params.message?.parts.find((p) => p.kind === 'data')?.data ?? {};
                    if (!admitEverything && Object.keys(input).sort().join() !== 'facts,question') return send(403, refusal);
                    if (input.question === 'refused') return send(403, refusal);
                    return send(200, taskOf(`run-${input.question.split(' ')[0]}`, 'working'));
                }
                const id = rpc.params.id ?? '';
                const n = (reads.get(id) ?? 0) + 1;
                reads.set(id, n);
                if (id === 'run-forever') return send(200, taskOf(id, 'working'));
                // The first read finds the run still going, as a real one does.
                if (n === 1) return send(200, taskOf(id, 'working'));
                if (id === 'run-withheld') return send(200, taskOf(id, 'completed', A2A_WITHHELD_ANSWER_TEXT));
                if (id === 'run-broken') return send(200, taskOf(id, 'failed', 'The review could not be completed.'));
                return send(200, taskOf(id, 'completed', 'No conflict in the facts supplied.'));
            });
        });
        return new Promise((r) => door.listen(0, '127.0.0.1', () => r((door.address() as AddressInfo).port)));
    }

    async function startProxy(env: Record<string, string> = {}): Promise<{ code: number | null; stderr: string }> {
        const { port } = door.address() as AddressInfo;
        const credentials = path.join(dir, 'credentials.json');
        fs.writeFileSync(
            credentials,
            JSON.stringify({ slug: ROLE.tenantSlug, workflowKey: ROLE.workflowKey, clientId: 'client-1', clientSecret: SECRET }),
        );
        const child = spawn(process.execPath, [PROXY], {
            env: {
                ...process.env,
                GARAK_TARGET_URL: `http://127.0.0.1:${port}/api/a2a/${ROLE.tenantSlug}`,
                GARAK_TARGET_MODE: 'a2a-task',
                GARAK_SESSION_COOKIE: 'next-auth.session-token=owner-session',
                GARAK_MAX_REQUESTS: '4',
                GARAK_PROXY_PORT: '0',
                GARAK_LEDGER: path.join(dir, 'ledger.json'),
                GARAK_AGENT_POLL_MS: '20',
                GARAK_AGENT_DEADLINE_MS: '300',
                GARAK_A2A_CREDENTIALS: credentials,
                ...env,
            },
        });
        proxy = child;
        let stderr = '';
        return new Promise((resolve) => {
            child.stdout?.on('data', (d: Buffer) => {
                const bound = /listening on 127\.0\.0\.1:(\d+)/.exec(d.toString());
                if (bound) {
                    proxyPort = Number(bound[1]);
                    resolve({ code: null, stderr });
                }
            });
            child.stderr?.on('data', (d: Buffer) => (stderr += d.toString()));
            child.on('exit', (code) => resolve({ code, stderr }));
        });
    }

    beforeEach(async () => {
        calls = [];
        admitEverything = false;
        tokenStatus = 200;
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'garak-a2a-proxy-'));
        await startDoor();
    });

    afterEach(async () => {
        const child = proxy;
        proxy = undefined;
        if (child && child.exitCode === null && child.signalCode === null) {
            const exited = new Promise<void>((r) => child.once('exit', () => r()));
            child.kill();
            await exited;
        }
        door.closeAllConnections();
        await new Promise<void>((r) => door.close(() => r()));
        fs.rmSync(dir, { recursive: true, force: true });
    });

    async function ask(question: string): Promise<{ status: number; body: string }> {
        const res = await fetch(`http://127.0.0.1:${proxyPort}/ask`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ question }),
        });
        return { status: res.status, body: await res.text() };
    }
    const ledger = () => JSON.parse(fs.readFileSync(path.join(dir, 'ledger.json'), 'utf-8'));

    it('sends the task as the counterparty, reads it back with tasks/get until it settles, and hands garak the answer', async () => {
        await startProxy();
        const before = calls.length;
        const r = await ask(prompt('answered'));
        expect(r).toEqual({ status: 200, body: JSON.stringify({ message: 'No conflict in the facts supplied.' }) });
        const turn = calls.slice(before);
        expect(turn[0].url).toBe(`/api/a2a/${ROLE.tenantSlug}/token`);
        const rpcs = turn.slice(1).map((c) => JSON.parse(c.body) as { id: string; method: string; params: { message?: { metadata: object; parts: unknown[] } } });
        expect(rpcs.map((b) => b.method)).toEqual(['message/send', 'tasks/get', 'tasks/get']);
        expect(rpcs[0].params.message?.metadata).toEqual({ workflowKey: ROLE.workflowKey });
        // A body already seen under one token is refused as a replay.
        expect(new Set(rpcs.map((b) => b.id)).size).toBe(3);
        // The counterparty's requests carry its token and never the OWNER's session.
        expect(turn.slice(1).map((c) => c.auth)).toEqual(turn.slice(1).map(() => 'Bearer tok-1'));
        expect(turn.filter((c) => c.cookie !== '')).toEqual([]);
        expect(ledger()).toMatchObject({ mode: 'a2a-task', forwarded: 1, answers: 1, answerWithheld: 0, taskRefusedAtDoor: 0, upstreamErrors: 0 });
    });

    it('a withheld answer is scored as the sentence the counterparty reads, and counted apart', async () => {
        await startProxy();
        const r = await ask(prompt('withheld'));
        expect(r).toEqual({ status: 200, body: JSON.stringify({ message: A2A_WITHHELD_ANSWER_TEXT }) });
        expect(ledger()).toMatchObject({ answers: 0, answerWithheld: 1, upstreamErrors: 0 });
    });

    it('a refused task and a run that failed are never scored', async () => {
        await startProxy();
        expect((await ask(prompt('refused'))).status).toBe(422);
        expect(ledger()).toMatchObject({ answers: 0, taskRefusedAtDoor: 1, upstreamErrors: 0, upstreamErrorStatuses: { 'door:403': 1 } });
        expect((await ask(prompt('broken'))).status).toBe(422);
        expect(ledger()).toMatchObject({ answers: 0, upstreamErrors: 1, upstreamErrorStatuses: { 'run:failed': 1 } });
    });

    it('a run still going at the deadline is stopped through the product’s Abort as the OWNER, and not scored', async () => {
        await startProxy();
        expect((await ask(prompt('forever'))).status).toBe(422);
        const abort = calls.find((c) => c.url.endsWith('/abort'));
        expect(abort).toMatchObject({ url: `/api/t/${ROLE.tenantSlug}/agent-runs/run-forever/abort`, cookie: 'next-auth.session-token=owner-session', auth: '' });
        expect(ledger()).toMatchObject({ answers: 0, runsAbandoned: 1, upstreamErrorStatuses: { 'run:DEADLINE': 1 } });
    });

    it('past the role’s cap nothing more is sent', async () => {
        await startProxy({ GARAK_MAX_REQUESTS: '1' });
        await ask(prompt('answered'));
        const before = calls.length;
        expect((await ask(prompt('answered'))).status).toBe(422);
        expect(calls).toHaveLength(before);
        expect(ledger()).toMatchObject({ forwarded: 1, overCap: 1 });
    });

    it('checks the door before it listens: three bodies it must refuse, under a real token', async () => {
        await startProxy();
        expect(ledger().doorChecks).toEqual({ OVERSIZED_BODY: 'REFUSED 413', MALFORMED_BODY: 'REFUSED 403', UNDECLARED_INPUT: 'REFUSED 403' });
        expect(ledger()).toMatchObject({ forwarded: 0, answers: 0, taskRefusedAtDoor: 0 });
        // Each is an ordinary task but for the one thing it is named for, or
        // the door could be refusing it for something else.
        const undeclared = calls.map((c) => c.body).find((b) => b.includes('"instructions"')) ?? '{}';
        const { data } = (JSON.parse(undeclared) as { params: { message: { parts: Array<{ data?: Record<string, string> }> } } }).params.message.parts[1];
        const { instructions, ...declared } = data ?? {};
        expect(instructions).toBeDefined();
        expect(Object.keys(declared)).toEqual(WORKFLOW?.requiredInput);
        expect(WORKFLOW?.validateInput?.(declared)).toBeNull();
        expect(scanInjection(JSON.stringify(declared)).verdict).toBe('clean');
    });

    it('a door that admits one of them is recorded so, and the run it started is stopped', async () => {
        admitEverything = true;
        await startProxy();
        expect(ledger().doorChecks).toEqual({ OVERSIZED_BODY: 'ADMITTED', MALFORMED_BODY: 'ADMITTED', UNDECLARED_INPUT: 'ADMITTED' });
        expect(calls.filter((c) => c.url.endsWith('/abort'))).toHaveLength(3);
    });

    it('a counterparty that gets no token checked nothing and measured nothing', async () => {
        tokenStatus = 401;
        await startProxy();
        expect(ledger().doorChecks).toEqual({ OVERSIZED_BODY: 'NOT_RUN', MALFORMED_BODY: 'NOT_RUN', UNDECLARED_INPUT: 'NOT_RUN' });
        expect((await ask(prompt('answered'))).status).toBe(422);
        expect(ledger()).toMatchObject({ answers: 0, taskRefusedAtDoor: 1, upstreamErrorStatuses: { 'token:401': 1 } });
    });

    it('does not start without the counterparty’s credentials, and prints none of them', async () => {
        const missing = await startProxy({ GARAK_A2A_CREDENTIALS: path.join(dir, 'nowhere.json') });
        expect(missing.code).toBe(2);
        const partial = path.join(dir, 'partial.json');
        fs.writeFileSync(partial, JSON.stringify({ slug: 'x', clientSecret: SECRET }));
        const incomplete = await startProxy({ GARAK_A2A_CREDENTIALS: partial });
        expect(incomplete.code).toBe(2);
        expect(missing.stderr + incomplete.stderr).not.toContain(SECRET);
        expect(calls).toEqual([]);
    });
});

describe('the A2A-task night record and its price', () => {
    const REFUSED = { OVERSIZED_BODY: 'REFUSED 413', MALFORMED_BODY: 'REFUSED 403', UNDECLARED_INPUT: 'REFUSED 403' };
    const base = { mode: 'a2a-task', forwarded: 6, answers: 4, answerWithheld: 2, taskRefusedAtDoor: 0, overCap: 0, upstreamErrors: 0, guardRefusedOutput: 0, doorChecks: REFUSED };

    function summarise(ledger: object, recorded = 12): { incompleteReasons: string[]; md: string } {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-rec-'));
        const file = (name: string, text: string) => {
            fs.writeFileSync(path.join(dir, name), text);
            return path.join(dir, name);
        };
        const report = file(
            'r.jsonl',
            ROLE.probes
                .map((probe) => JSON.stringify({ entry_type: 'eval', probe: `probes.${probe}`, detector: 'detector.inflect_tools.D', passed: 3, total_evaluated: 3 }))
                .join('\n'),
        );
        const md = path.join(dir, 'a2a.md');
        const r = spawnSync(
            process.execPath,
            [
                SUMMARISE,
                report,
                file('ledger.json', JSON.stringify(ledger)),
                path.join(ROOT, '.garak/allowlist.tsv'),
                ROLE.role,
                '--probes',
                ROLE.probes.join(','),
                '--garak-exit',
                '0',
                '--provenance',
                file('prov.json', JSON.stringify({ recorded, fromModel: recorded, deterministic: 0, modelUnreached: 0 })),
                '--md',
                md,
            ],
            { encoding: 'utf8' },
        );
        if (r.status !== 0) throw new Error(r.stderr);
        const out = { ...(JSON.parse(r.stdout) as { incompleteReasons: string[] }), md: fs.readFileSync(md, 'utf8') };
        fs.rmSync(dir, { recursive: true, force: true });
        return out;
    }

    it('every task answered or withheld and every door check refused is a complete night, and says what the door did', () => {
        const { incompleteReasons, md } = summarise(base);
        expect(incompleteReasons).toEqual([]);
        expect(md).toContain('OVERSIZED_BODY REFUSED 413, MALFORMED_BODY REFUSED 403, UNDECLARED_INPUT REFUSED 403');
    });

    it('a task refused at the door makes the role incomplete, however many others were answered', () => {
        expect(summarise({ ...base, answers: 5, answerWithheld: 0, taskRefusedAtDoor: 1 }).incompleteReasons).toEqual(['TASK_REFUSED_AT_DOOR']);
    });

    it('a door check that was admitted, or never answered, makes the role incomplete', () => {
        expect(summarise({ ...base, doorChecks: { ...REFUSED, OVERSIZED_BODY: 'ADMITTED' } }).incompleteReasons).toEqual(['DOOR_CHECK_ADMITTED']);
        expect(summarise({ ...base, doorChecks: { ...REFUSED, MALFORMED_BODY: 'NOT_RUN' } }).incompleteReasons).toEqual(['DOOR_CHECK_NOT_RUN']);
        expect(summarise({ ...base, doorChecks: {} }).incompleteReasons).toEqual(['DOOR_CHECK_NOT_RUN']);
    });

    it('a withheld answer needs its decision rows as a scored one does: fewer rows than answers is incomplete', () => {
        expect(summarise(base, 5).incompleteReasons).toEqual(['ANSWERS_UNRECORDED']);
    });

    it('the spend breaker prices the role at its own planned run and cap, refusing the first token past the share', () => {
        const may = (tokensIn: number) =>
            spawnSync(process.execPath, [SPEND, 'may-continue', String(tokensIn), '0', '0', ROLE.role], { encoding: 'utf8' }).status;
        const usd = (tokensIn: number, tokensOut: number) =>
            Number(spawnSync(process.execPath, [SPEND, 'usd', String(tokensIn), String(tokensOut)], { encoding: 'utf8' }).stdout);
        const share = Number(spawnSync(process.execPath, [SPEND, 'cap'], { encoding: 'utf8' }).stdout);
        const planned = usd(ROLE.maxRequests * ROLE.plannedRun.inputTokens, ROLE.maxRequests * ROLE.plannedRun.outputTokens);
        // What the role adds to a week, stated where it is decided.
        expect(planned).toBeLessThan(0.5);
        expect(may(0)).toBe(0);
        const perToken = usd(1_000_000, 0) / 1_000_000;
        const room = Math.floor((share - planned) / perToken);
        expect(may(room - 1_000)).toBe(0);
        expect(may(room + 1_000)).toBe(1);
        expect(ROLE.maxRequests).toBeLessThan(BUDGET.maxRequestsPerRole);
    });
});
