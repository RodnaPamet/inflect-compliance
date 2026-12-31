#!/usr/bin/env node
/**
 * The PM module's latency harness (Islestone module A41b; Islestone's
 * `scripts/perf/run.mjs`, its Hardening H2b, same licensor, made shorter).
 *
 *   node scripts/pm-perf/run.mjs [--base-url URL] [--shape 10k|100k] [--enforce]
 *       [--out DIR] [--only a,b] [--samples N] [--warmup N]
 *
 * Against the BUILT app (`npm run start`) and a workspace of the scale seed
 * (`scripts/pm-seed-scale/`), it signs in through the credentials flow as the
 * workspace's owner (the seed's heavy member), finds what each scenario of
 * `budgets.json` reads through the API, warms it and takes its samples one
 * after another: the time from the request to the last byte of its answer. A
 * screen is its page and the reads it makes, moment by moment (`screens.mjs`).
 *
 * It writes `pm-latency.json` and `pm-latency.md` to `--out` (and the Markdown
 * to `$GITHUB_STEP_SUMMARY` when set) and exits 0 when every scenario measured
 * and, with `--enforce`, kept its budget; 1 when one measured nothing, or
 * missed its budget twice with `--enforce`; 2 on a usage error or when it
 * cannot sign in.
 *
 * `launch.mjs` borrows its people from here: many of them at once, in many workspaces.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseArgs } from 'node:util';
import { gunzipSync, gzipSync } from 'node:zlib';

import { Agent, request } from 'undici';

import { budgetProblems, judge, renderMarkdown, SHAPES, takeSamples, verdictOf } from './lib.mjs';
import { addressOf, fromInside, screensOf } from './screens.mjs';

/** The seed's password for the account that measures (`PM_PERF_PASSWORD` in `scripts/pm-seed-scale/sign-in.ts`, held equal by the harness's test): a throwaway value on a throwaway database. */
export const PM_PERF_PASSWORD = 'pm-perf-disposable-2027'; // pragma: allowlist secret
const OPEN = 'BACKLOG,UNSTARTED,STARTED';
const SEARCH_QUERY = 'задачата проекта';
const FILE_QUERY = 'договор';
const DAY_MS = 86_400_000;
const day = (t) => new Date(t).toISOString().slice(0, 10);

function usage(message) {
    process.stderr.write(`pm-perf: ${message}\n`);
    process.exit(2);
}

const agent = new Agent({ keepAliveTimeout: 60_000, connections: 256 });
/** Streams hold a connection each, so the scenarios' requests never wait behind one. */
const streamAgent = new Agent({ keepAliveTimeout: 1_000, connections: 2_000, bodyTimeout: 120_000 });
const isOk = (status) => status >= 200 && status < 300;

/** One request, timed to the last byte of its body (gzip accepted, as a browser does). */
export async function call(s, method, urlPath, { body, headers = {} } = {}) {
    const started = performance.now();
    const res = await request(`${s.base}${urlPath}`, {
        method,
        dispatcher: agent,
        headers: { cookie: s.cookie, origin: s.base, 'accept-encoding': 'gzip', accept: 'application/json, text/html', ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    const raw = Buffer.from(await res.body.arrayBuffer());
    const ms = performance.now() - started;
    return { status: res.statusCode, ms, raw, gzipped: res.headers['content-encoding'] === 'gzip', headers: res.headers };
}

const plainOf = (r) => (r.gzipped ? gunzipSync(r.raw) : r.raw);
function bodyOf(r) {
    const text = plainOf(r).toString('utf8');
    try {
        return JSON.parse(text);
    } catch {
        return text;
    }
}

function keepCookies(headers, jar) {
    for (const c of [headers['set-cookie'] ?? []].flat()) {
        const pair = c.split(';')[0];
        const eq = pair.indexOf('=');
        jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1));
    }
    return [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
}

/** The credentials flow as the sign-in page posts it: the session's cookies and its person. */
export async function signIn(base, email, password) {
    const jar = new Map();
    const csrf = await request(`${base}/api/auth/csrf`, { dispatcher: agent });
    let cookie = keepCookies(csrf.headers, jar);
    const { csrfToken } = await csrf.body.json();
    const res = await request(`${base}/api/auth/callback/credentials`, {
        method: 'POST',
        dispatcher: agent,
        headers: { 'content-type': 'application/x-www-form-urlencoded', origin: base, cookie },
        body: new URLSearchParams({ csrfToken, email, password, json: 'true', callbackUrl: `${base}/` }).toString(),
    });
    cookie = keepCookies(res.headers, jar);
    await res.body.dump();
    const session = await (await request(`${base}/api/auth/session`, { dispatcher: agent, headers: { cookie } })).body.json();
    if (session?.user?.email !== email) throw new Error(`could not sign in at ${base} (is the seeded database behind it, and the server's DATA_ENCRYPTION_KEY the seed's?)`);
    return { base, cookie, userId: session.user.id };
}

/** Open the change-notice stream and hand every notice to whoever waits for it; `onEnd` hears that it closed. */
export async function openStream(s, urlPath, onEnd = () => undefined) {
    const res = await request(`${s.base}${urlPath}`, { method: 'GET', dispatcher: streamAgent, headers: { cookie: s.cookie, accept: 'text/event-stream' } });
    if (res.statusCode !== 200) {
        await res.body.dump();
        return { status: res.statusCode };
    }
    const waiting = new Set();
    let buffer = '';
    const seen = [];
    res.body.setEncoding('utf8');
    res.body.on('data', (chunk) => {
        buffer += chunk;
        for (let cut = buffer.indexOf('\n\n'); cut >= 0; cut = buffer.indexOf('\n\n')) {
            const block = buffer.slice(0, cut);
            buffer = buffer.slice(cut + 2);
            seen.push(block);
            for (const w of [...waiting]) if (w.accepts(block)) w.done(true);
        }
    });
    res.body.on('error', () => undefined);
    res.body.once('close', onEnd);
    const waitFor = (accepts, timeoutMs = 10_000) =>
        new Promise((resolve) => {
            const w = {
                accepts,
                done: (answer) => {
                    clearTimeout(timer);
                    waiting.delete(w);
                    resolve(answer);
                },
            };
            const timer = setTimeout(() => w.done(false), timeoutMs);
            waiting.add(w);
        });
    return { status: 200, waitFor, ready: () => (seen.length > 0 ? Promise.resolve(true) : waitFor(() => true)), close: () => res.body.destroy() };
}

/** What the scenarios read and write, found through the API as a person's screens find it. */
export async function findWorld(s, api) {
    const get = async (p) => {
        const r = await call(s, 'GET', api(p));
        if (r.status !== 200) throw new Error(`GET ${p} answered ${r.status}: ${String(plainOf(r)).slice(0, 200)}`);
        return bodyOf(r);
    };
    const projects = await get('/projects');
    const big = projects.find((p) => p.keyPrefix === 'AA');
    const small = projects.find((p) => p.keyPrefix === 'AB');
    if (!big || !small) throw new Error('the seeded projects AA and AB are missing');
    const states = await get(`/teams/${small.teamId}/workflow-states`);
    const boardStates = await get(`/teams/${big.teamId}/workflow-states`);
    const items = (await get(`/work-items?projectId=${small.id}&stateCategory=${OPEN}&order=manual&limit=100`)).items;
    const fields = await get(`/projects/${small.id}/custom-fields`);
    const webhooks = await get('/webhooks');
    const records = await get(`/checklist-records?projectId=${small.id}`);
    const pages = await get(`/pages?projectId=${small.id}`);
    const list = (x) => (Array.isArray(x) ? x : (x.items ?? x.webhooks ?? x.records ?? x.pages ?? x.fields ?? []));
    return {
        big,
        small,
        items,
        stateOf: (category) => states.find((x) => x.category === category).id,
        todoId: boardStates.find((x) => x.name === 'Todo').id,
        boardStateIds: boardStates.map((x) => x.id),
        fieldId: list(fields).find((f) => f.name === 'Stage').id,
        webhookId: list(webhooks)[0].id,
        recordId: list(records)[0].id,
        pageId: list(pages)[0].id,
        typeId: list(await get('/work-item-types'))[0].id,
    };
}

/** One runner a scenario of `budgets.json`, by id. `inside`: whoever opens a page is already in the app. */
export function runners(s, w, api, slug, { inside = false } = {}) {
    const get = (p, problemOf) => async () => {
        const r = await call(s, 'GET', api(p));
        const problem = isOk(r.status) ? problemOf(bodyOf(r)) : null;
        return { ok: isOk(r.status) && !problem, status: r.status, ms: r.ms, problem, size: { bytes: plainOf(r).length, gzipBytes: r.gzipped ? r.raw.length : gzipSync(r.raw).length } };
    };
    /** One request of a screen: what it answered, and what was wrong with it. */
    const ask = async (request) => {
        const r = await call(s, request.post ? 'POST' : 'GET', api(addressOf(request)), request.post ? { body: {} } : {});
        if (!isOk(r.status)) return { status: r.status, problem: null, ok: false };
        // A read that was refused stands among the others with its own status, and is no measurement.
        const at = Array.isArray(request) ? bodyOf(r).answers.findIndex((answer) => !answer || !isOk(answer.status)) : -1;
        return { status: r.status, ok: at === -1, problem: at === -1 ? null : `${request[at].split('?')[0]} answered nothing` };
    };
    /** Open a screen: its page, then its moments one after another. The page is the whole document, or `inside` the app what the router asks for. */
    const screen = (id) => async () => {
        const { page, moments } = screensOf({
            projectId: w.big.id,
            projectKey: w.big.keyPrefix,
            boardStateIds: w.boardStateIds,
            itemId: w.items[10].id,
            itemProjectId: w.small.id,
            pageId: w.pageId,
            pageProjectId: w.small.id,
            userId: s.userId,
        })[id];
        const started = performance.now();
        if (page !== undefined) {
            const router = inside ? fromInside(slug) : null;
            const opened = await call(s, 'GET', `/t/${slug}/pm${page}${router ? `${page.includes('?') ? '&' : '?'}${router.search}` : ''}`, router ? { headers: router.headers } : {});
            if (opened.status !== 200) return { ok: false, status: opened.status, ms: NaN, problem: 'the page did not answer (signed out, or not found?)' };
        }
        for (const moment of moments) {
            const bad = (await Promise.all(moment.map(ask))).find((answer) => !answer.ok);
            if (bad) return { ...bad, ms: NaN };
        }
        return { ok: true, status: 200, ms: performance.now() - started };
    };
    const versions = new Map(w.items.map((x) => [x.id, x.version]));
    const write = async (method, p, body, headers) => {
        const r = await call(s, method, api(p), { body, headers });
        const answer = bodyOf(r);
        return { ok: isOk(r.status), status: r.status, ms: r.ms, answer, problem: isOk(r.status) ? null : String(answer?.error?.message ?? '').slice(0, 160) || null };
    };
    const [edited, moved, reordered, anchor, timed] = w.items;
    const edit = async (run, tag) => {
        const r = await write('PATCH', `/work-items/${edited.id}`, { title: `Perf ${tag} ${run}` }, { 'if-match': `"${versions.get(edited.id)}"` });
        if (r.ok) versions.set(edited.id, r.answer.version);
        return r;
    };
    const some = (key, of) => (b) => (Array.isArray(b?.[key]) && b[key].length > 0 ? null : `${of} answered no rows`);
    const answered = (of) => (b) => (b && typeof b === 'object' && !b.error ? null : `${of} answered nothing`);
    const items = some('items', 'the list');
    const p = w.small.id;
    const since = `from=${day(Date.now() - 84 * DAY_MS)}&to=${day(Date.now())}`;
    const monday = day(Date.now() - ((new Date().getUTCDay() + 6) % 7) * DAY_MS - 14 * DAY_MS);
    let watcher = null;
    return {
        'list-project': get(`/work-items?projectId=${p}&order=manual&limit=50`, items),
        'list-workspace-due': get(`/work-items?stateCategory=${OPEN}&priority=HIGH,URGENT&order=due&limit=50`, items),
        'list-custom-field-sort': get(`/work-items?projectId=${p}&order=cf:${w.fieldId}&limit=50`, items),
        'list-q': get(`/work-items?q=${encodeURIComponent(SEARCH_QUERY)}&order=manual&limit=50`, items),
        'board-column': get(`/work-items?projectId=${w.big.id}&stateId=${w.todoId}&order=manual&limit=50`, items),
        'board-load': screen('board-load'),
        search: get(`/search?q=${encodeURIComponent(SEARCH_QUERY)}&limit=20`, some('hits', 'the search')),
        'search-files': get(`/search/files?q=${encodeURIComponent(FILE_QUERY)}&limit=20`, some('hits', 'the file search (is PM_FILES=1?)')),
        detail: get(`/work-items/${w.items[10].id}`, (b) => (b?.id === w.items[10].id ? null : 'the detail answered another item')),
        'detail-sheet': screen('detail-sheet'),
        'my-work': screen('my-work'),
        timeline: get(`/work-items/timeline?projectId=${w.big.id}&stateCategory=${OPEN}`, some('rows', 'the timeline')),
        calendar: get(`/work-items/calendar?projectId=${w.big.id}&from=${day(Date.now() - 14 * DAY_MS)}&to=${day(Date.now() + 27 * DAY_MS)}`, some('items', 'the calendar')),
        roadmap: get('/roadmap', some('projects', 'the roadmap')),
        'checklist-record-open': get(`/checklist-records/${w.recordId}`, answered('the checklist record')),
        'page-open': screen('page-open'),
        'time-week': get(`/time-entries?week=${monday}`, some('entries', 'the week')),
        'time-totals': get(`/time-totals?from=${day(Date.now() - 90 * DAY_MS)}&to=${day(Date.now())}&groupBy=project`, some('groups', 'Time totals')),
        workload: get('/workload?weeks=12', some('people', 'the workload')),
        'analytics-throughput': get(`/analytics/throughput?${since}&bin=week`, some('bins', 'throughput')),
        'analytics-flow': get(`/analytics/flow?projectId=${w.big.id}&${since}&burnUp=1`, some('days', 'flow')),
        'analytics-waiting': get(`/analytics/waiting?projectId=${w.big.id}&${since}`, answered('time waiting')),
        'analytics-forecast': get(`/analytics/forecast?projectId=${w.big.id}`, answered('the forecast')),
        inbox: get('/inbox?view=all', items),
        'inbox-count': get('/inbox/unread-count', answered('the count')),
        'automation-log': get('/automation-executions?limit=50', items),
        'webhook-log': get(`/webhooks/${w.webhookId}/deliveries`, some('items', 'the delivery log')),
        'intake-queue': get('/intake/requests', some('items', 'the queue')),
        'stream-connect': async () => {
            const started = performance.now();
            const stream = await openStream(s, api('/change-notices'));
            if (stream.status !== 200) return { ok: false, status: stream.status, ms: NaN };
            const ready = await stream.ready();
            const ms = performance.now() - started;
            stream.close();
            return { ok: ready, status: 200, ms, problem: ready ? null : 'the stream sent nothing' };
        },
        create: (run) => write('POST', '/work-items', { projectId: p, typeId: w.typeId, title: `Perf create ${run}`, description: 'Задачата на проекта and a description to index.' }),
        edit: (run) => edit(run, 'edit'),
        move: (run) => write('POST', `/work-items/${moved.id}/move`, { stateId: w.stateOf(run % 2 === 0 ? 'STARTED' : 'UNSTARTED') }),
        reorder: (run) => write('POST', `/work-items/${reordered.id}/move`, { position: run % 2 === 0 ? { afterId: anchor.id } : { beforeId: anchor.id } }),
        'bulk-state': (run) => write('POST', '/work-items/bulk/state', { workItemIds: w.items.slice(20, 100).map((x) => x.id), stateId: w.stateOf(run % 2 === 0 ? 'UNSTARTED' : 'BACKLOG') }),
        // Before the half year the seed fills: there the owner's days are full, and most of their weeks approved.
        'time-add': (run) => write('POST', '/time-entries', { workItemId: timed.id, workDate: day(Date.now() - (400 + (run % 90)) * DAY_MS), minutes: 1 }),
        // A write, until another open tab of the same person hears of it.
        'notice-delivery': async (run) => {
            if (!watcher) {
                watcher = await openStream(s, api('/change-notices'));
                if (watcher.status !== 200 || !(await watcher.ready())) return { ok: false, status: watcher.status, ms: NaN, problem: 'the watching stream did not open' };
            }
            const started = performance.now();
            const heard = watcher.waitFor((block) => block.includes('"workItem"') && block.includes(edited.id));
            const r = await edit(run, 'notice');
            if (!r.ok) return r;
            const told = await heard;
            return { ok: told, status: r.status, ms: performance.now() - started, problem: told ? null : 'the other tab heard nothing within 10 s' };
        },
        _close: () => watcher?.close?.(),
    };
}

async function main() {
    const { values: args } = parseArgs({
        options: {
            'base-url': { type: 'string', default: 'http://localhost:3000' },
            shape: { type: 'string', default: '10k' },
            enforce: { type: 'boolean', default: false },
            out: { type: 'string', default: 'pm-perf-report' },
            only: { type: 'string' },
            samples: { type: 'string' },
            warmup: { type: 'string' },
        },
        strict: true,
    });
    if (!SHAPES.includes(args.shape)) usage(`--shape must be one of ${SHAPES.join(', ')}`);
    const budgets = JSON.parse(fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), 'budgets.json'), 'utf8'));
    const problems = budgetProblems(budgets);
    if (problems.length > 0) usage(`budgets.json: ${problems.join('; ')}`);
    const only = args.only ? args.only.split(',') : Object.keys(budgets.scenarios);
    const unknown = only.filter((id) => !budgets.scenarios[id]);
    if (unknown.length > 0) usage(`unknown scenarios: ${unknown.join(', ')}`);

    const slug = `pm-perf-${args.shape}`;
    const s = await signIn(args['base-url'].replace(/\/$/, ''), `pm-perf+${slug}-0@example.invalid`, PM_PERF_PASSWORD);
    const api = (p) => `/api/t/${slug}/pm${p}`;
    const run = runners(s, await findWorld(s, api), api, slug);
    const count = (id, key) => Number(args[key] ?? budgets.scenarios[id][key] ?? budgets[key]);
    const attempt = async (id) => {
        let size = null;
        const taken = await takeSamples(
            async (n) => {
                const sample = await run[id](n);
                size = sample.size ?? size;
                return sample;
            },
            { samples: count(id, 'samples'), warmup: count(id, 'warmup') },
        );
        return { ...taken, size, verdict: judge(taken.summary, budgets.scenarios[id], args.shape, budgets.tolerance, size) };
    };
    const scenarios = {};
    for (const id of only) {
        const attempts = [await attempt(id)];
        while (attempts[attempts.length - 1].verdict.missed && attempts.length <= budgets.reruns) attempts.push(await attempt(id));
        scenarios[id] = { label: budgets.scenarios[id].label, reportedBecause: budgets.scenarios[id].reportedBecause, attempts };
        const last = attempts[attempts.length - 1];
        process.stdout.write(`${id}: p50 ${last.summary.p50} ms, p95 ${last.summary.p95} ms, ${last.ok} of ${last.samples}${last.problems.length ? ` (${last.problems.join('; ')})` : ''}\n`);
    }
    run._close();
    const summary = { shape: args.shape, enforce: args.enforce, tolerance: budgets.tolerance, startedAt: new Date().toISOString(), scenarios, verdict: verdictOf({ scenarios, enforce: args.enforce }) };
    fs.mkdirSync(args.out, { recursive: true });
    const markdown = renderMarkdown(summary);
    fs.writeFileSync(path.join(args.out, 'pm-latency.json'), JSON.stringify(summary, null, 2));
    fs.writeFileSync(path.join(args.out, 'pm-latency.md'), markdown);
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown);
    process.stdout.write(`\n${markdown}\n`);
    process.exit(summary.verdict.failed ? 1 : 0);
}

if (process.argv[1] && import.meta.url === new URL(`file://${path.resolve(process.argv[1])}`).href) {
    main().catch((err) => {
        process.stderr.write(`pm-perf: ${err?.stack ?? err}\n`);
        process.exit(2);
    });
}
