/**
 * What the PM module's Redis keys, live streams, presence and pages cost in
 * memory (Islestone module A41c; Islestone's hardening item H4: "the Redis and
 * memory measurement").
 *
 *   npm run perf:pm-memory -- --shape 10k
 *
 * A measurement, not a check: it prints figures and holds nothing to a
 * budget. The server's halves run in this process, through the code the app
 * and the collaboration server run; the browsers run in a process of their
 * own (`memory-clients.mjs`). What a step holds is the heap and the buffers
 * after a collection, less the same before it. The app's own share of a
 * request (Next.js's request and its context) is not in a stream's figure.
 *
 * Needs the seeded database (`npm run seed:pm-scale`) and a REDIS_URL. It signs members of the heavy workspace
 * in, and removes those sessions and its own Redis keys when it ends.
 */
import { fork, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { Readable } from 'node:stream';
import { parseArgs } from 'node:util';

import * as Y from 'yjs';

import { enqueue, getQueue, closeQueue } from '@/app-layer/jobs/queue';
import { attachChangeNoticeStream, deliverChangeNotice } from '@/app-layer/usecases/pm/change-notice-hub';
import { claimChatStateNonce } from '@/lib/pm/chat/oauth-state';
import { rememberSlackEvent } from '@/lib/pm/chat/seen-events';
import { COLLAB_LIMITS } from '@/lib/pm/collab/limits';
import { createCollabServer } from '@/lib/pm/collab/server';
import { issueCollabToken, issuePresenceToken, itemDocumentName, pageDocumentName } from '@/lib/pm/collab/token';
import { pmNoticeKeysOf } from '@/lib/pm/live/notice-filter';
import { NOTICE_STREAM_CAPS } from '@/lib/pm/live/open-notice-streams';
import { sseResponse } from '@/lib/pm/live/sse-response';
import { prisma } from '@/lib/prisma';
import { getRedisOrThrow } from '@/lib/redis';

const ORIGIN = 'http://memory.pm-perf.test';
const MARK = 'pm-perf-memory';
const KIB = 1024;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const say = (line: string) => process.stdout.write(`${line}\n`);

/** Heap and buffers held after a collection, in bytes, and what the operating system counts. */
async function held(): Promise<{ bytes: number; rss: number }> {
    for (let i = 0; i < 4; i++) {
        (globalThis as { gc?: () => void }).gc!();
        // guardrail-allow: n+1 — four collections, a moment apart.
        await pause(150);
    }
    const m = process.memoryUsage();
    return { bytes: m.heapUsed + m.external, rss: m.rss };
}

/** The browsers, in a process of their own; `open` answers once all they were asked for is. */
async function browsers(): Promise<{ open: (ask: object) => Promise<void>; close: () => Promise<void> }> {
    const child: ChildProcess = fork(path.join(__dirname, 'memory-clients.mjs'), { execArgv: [], stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    const next = () => new Promise<{ failure?: string }>((resolve) => child.once('message', (m) => resolve(m as { failure?: string })));
    await next();
    return {
        open: async (ask) => {
            const answer = next();
            child.send(ask);
            const { failure } = await answer;
            if (failure) throw new Error(`the browsers could not open: ${failure}`);
        },
        close: () => new Promise((resolve) => child.once('exit', () => resolve()) && child.kill()),
    };
}

/** What `count` things a browser opens hold in this process, each. */
async function each(label: string, count: number, ask: object, open?: () => void): Promise<void> {
    const before = await held();
    const clients = await browsers();
    await clients.open(ask);
    const after = await held();
    say(`${label}: ${count} hold ${((after.bytes - before.bytes) / KIB / KIB).toFixed(1)} MiB, ${((after.bytes - before.bytes) / KIB / count).toFixed(1)} KiB each (resident ${((after.rss - before.rss) / KIB / count).toFixed(1)} KiB each)`);
    open?.();
    await clients.close();
    await pause(500);
}

async function redisKeys(): Promise<void> {
    const redis = getRedisOrThrow();
    const usage = async (key: string) => Number(await redis.memory('USAGE', key));
    await rememberSlackEvent(`Ev${MARK.replace(/-/g, '')}`);
    const nonce = randomUUID();
    await claimChatStateNonce(nonce);
    say(`redis: a Slack event remembered for 2 hours ${await usage(`pm-chat-event:Ev${MARK.replace(/-/g, '')}`)} bytes; a sign-in state claimed for 10 minutes ${await usage(`pm-chat-oauth-state:${nonce}`)} bytes`);
    await redis.del(`pm-chat-event:Ev${MARK.replace(/-/g, '')}`, `pm-chat-oauth-state:${nonce}`);
    const queue = getQueue();
    const payload = { tenantId: randomUUID(), deliveryId: randomUUID() };
    const job = await enqueue('pm-webhook-delivery', payload, { delay: 3_600_000 });
    say(`redis: a waiting job that names one record (a webhook's delivery) ${await usage(queue.toKey(job.id!))} bytes`);
    await job.remove();
}

async function streams(tenantId: string, permissions: unknown): Promise<void> {
    const count = NOTICE_STREAM_CAPS.perWorkspace;
    let n = 0;
    const server = http.createServer((_req, res) => {
        const gone = new AbortController();
        res.on('close', () => gone.abort());
        const holder = { viewer: { userId: `person-${(n += 1) % 100}`, keys: pmNoticeKeysOf(permissions), visibility: { kind: 'ALL' as const } } };
        const answer = sseResponse({ signal: gone.signal, retryMs: 5_000, open: (channel) => attachChangeNoticeStream(tenantId, holder, channel) });
        res.writeHead(200, Object.fromEntries(answer.headers));
        Readable.fromWeb(answer.body as Parameters<typeof Readable.fromWeb>[0]).pipe(res);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
    await each('live streams, a workspace at its cap', count, { streams: count, url }, () => {
        const started = performance.now();
        for (let i = 0; i < 100; i++) deliverChangeNotice(tenantId, { kind: 'workItem', op: 'upsert', id: `item${i}`, projectId: 'project', version: 2 });
        say(`live streams: one notice to ${count} streams takes ${((performance.now() - started) / 100).toFixed(2)} ms of the process`);
    });
    const list = String(await getRedisOrThrow().client('LIST'));
    const subscriber = list.split('\n').find((line) => line.includes('name=inflect-pm-notices'));
    say(`redis: the app process's one notice subscription, whatever the workspaces and tabs: ${/tot-mem=(\d+)/.exec(subscriber ?? '')?.[1] ?? 'not found'} bytes`);
    server.close();
}

/** A page's text in the server: what a document of about `kib` KiB of stored state holds once loaded. */
async function pageText(paragraphs: number): Promise<void> {
    const source = new Y.Doc();
    source.transact(() => {
        const body = source.getXmlFragment('default');
        for (let i = 0; i < paragraphs; i++) {
            const paragraph = new Y.XmlElement('paragraph');
            paragraph.insert(0, [new Y.XmlText('What was agreed, why, and what it leaves open for the next time we meet about it here.')]);
            body.insert(i, [paragraph]);
        }
    });
    const state = Y.encodeStateAsUpdate(source);
    const before = await held();
    const loaded = Array.from({ length: 10 }, () => {
        const doc = new Y.Doc();
        Y.applyUpdate(doc, state);
        return doc;
    });
    const after = await held();
    const bytes = (after.bytes - before.bytes) / loaded.length;
    say(`a page's text: ${paragraphs} paragraphs, ${(state.length / KIB).toFixed(0)} KiB stored, hold ${(bytes / KIB).toFixed(0)} KiB loaded, ${(bytes / state.length).toFixed(1)} times`);
}

async function collaboration(tenantId: string): Promise<void> {
    const perPerson = COLLAB_LIMITS.connectionsPerPerson;
    const people = await prisma.tenantMembership.findMany({ where: { tenantId, status: 'ACTIVE' }, orderBy: { userId: 'asc' }, take: COLLAB_LIMITS.connectionsPerWorkspace / perPerson, select: { userId: true, user: { select: { sessionVersion: true } } } });
    const tabs = people.length * perPerson;
    const items = await prisma.workItem.findMany({ where: { tenantId, deletedAt: null, project: { deletedAt: null } }, orderBy: { id: 'asc' }, take: tabs, select: { id: true } });
    const pages = await prisma.page.findMany({ where: { tenantId, deletedAt: null, kind: 'TEXT' }, orderBy: { id: 'asc' }, take: tabs, select: { id: true } });
    const sessions = people.map((p) => ({ sessionId: `${MARK}-${randomUUID()}`, userId: p.userId, tenantId, expiresAt: new Date(Date.now() + 3_600_000) }));
    await prisma.userSession.createMany({ data: sessions });
    const collab = createCollabServer({ allowedOrigins: [ORIGIN], port: 0, upgradesPerIpPerMinute: 100_000 });
    await collab.server.listen();
    const at = { url: `ws://127.0.0.1:${collab.server.address.port}`, origin: ORIGIN };
    const claims = (n: number) => {
        const p = n % people.length;
        return { tenantId, userId: people[p]!.userId, userSessionId: sessions[p]!.sessionId, sessionVersion: people[p]!.user.sessionVersion };
    };
    const onItem = (n: number, id: string) => ({ name: itemDocumentName(tenantId, id), token: issuePresenceToken({ ...claims(n), workItemId: id }) });
    const onPage = (n: number, id: string) => ({ name: pageDocumentName(tenantId, id), token: issueCollabToken({ ...claims(n), pageId: id, access: 'write' }) });
    const all = Array.from({ length: tabs }, (_, n) => n);
    try {
        await each("presence: tabs, each alone on an item (a socket, a room and a connection)", tabs, { ...at, tabs: all.map((n) => [onItem(n, items[n]!.id)]) });
        await each(`presence: tabs, ${people.length} people on each item (a socket and a connection)`, tabs, { ...at, tabs: all.map((n) => [onItem(n, items[Math.floor(n / people.length)]!.id)]) });
        const alone = Math.min(tabs, pages.length);
        await each('pages: tabs, each alone on an empty page (a socket, a document and a connection)', alone, { ...at, tabs: all.slice(0, alone).map((n) => [onPage(n, pages[n]!.id)]) });
    } finally {
        await collab.stop();
        await prisma.userSession.deleteMany({ where: { sessionId: { in: sessions.map((s) => s.sessionId) } } });
    }
}

async function main(): Promise<void> {
    if (!('gc' in globalThis)) throw new Error('run it as `npm run perf:pm-memory`: it needs --expose-gc');
    const { values } = parseArgs({ options: { shape: { type: 'string', default: '10k' } }, strict: true });
    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { slug: `pm-perf-${values.shape}` }, select: { id: true } });
    await redisKeys();
    await streams(tenant.id, { pm: { view: true }, pm_work: { view: true } });
    await pageText(1_000);
    await pageText(10_000);
    await collaboration(tenant.id);
    await closeQueue();
}

main().then(
    () => process.exit(0),
    (err) => {
        process.stderr.write(`pm-perf memory: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
        process.exit(1);
    },
);
