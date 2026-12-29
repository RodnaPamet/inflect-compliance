/**
 * What other people do while an import runs: two large uploads being finished, a
 * document read for search and a ZIP of evidence, each begun again as soon as it
 * ends, so all of them stay beside it. Every five seconds one empty job says how
 * long a job waits for the worker.
 *
 *   tsx beside.ts <mix|wait>   until GATE_OUT/stop exists
 */
import { appendFileSync, existsSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import { QueueEvents } from 'bullmq';

import { enqueue, getQueue } from '@/app-layer/jobs/queue';
import { STAFF_UPLOADS } from '@/app-layer/services/stored-upload-purposes';
import { completeStoredUpload } from '@/app-layer/usecases/stored-uploads';
import { prisma } from '@/lib/prisma';
import { getStorageProvider } from '@/lib/storage';

import { freshBytes, MIB, openWorkspace, sendParts, sha256, start } from '../../tests/helpers/pieces-fixture';
import { buildZip } from '../../tests/helpers/zip-builder';

const OUT = process.env.GATE_OUT!;
const LARGE = Number(process.env.GATE_UPLOAD_MIB ?? 400) * MIB;
const stopped = () => existsSync(`${OUT}/stop`);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const say = (what: string, about: object) => appendFileSync(`${OUT}/beside.jsonl`, `${JSON.stringify({ at: new Date().toISOString(), what, ...about })}\n`);

type Work = (round: number) => Promise<{ ended: () => Promise<string | null>; about: object }>;

async function again(what: string, tenantId: string, work: Work) {
    for (let round = 1; !stopped(); round++) {
        const { ended, about } = await work(round);
        const from = Date.now();
        let how: string | null = null;
        while (!(how = await ended()) && !stopped()) await pause(500);
        say(what, { round, how: how ?? 'STILL_GOING', seconds: Math.round((Date.now() - from) / 1000), ...about });
        // Files the earlier rounds stored, so the disk stays small.
        const done = await prisma.fileRecord.findMany({ where: { tenantId }, select: { id: true, pathKey: true }, take: 200 });
        for (const { pathKey } of done) await getStorageProvider().delete(pathKey).catch(() => undefined);
    }
}

async function send(ctx: Parameters<typeof start>[0], bytes: Buffer, over: Parameters<typeof start>[2]) {
    const upload = await start(ctx, bytes, over);
    for (let n = 1; n <= upload.partCount; n++) await sendParts(ctx, upload, bytes, [n]);
    await completeStoredUpload(ctx, STAFF_UPLOADS, upload.id);
    return upload.id;
}

const workspace = async (name: string) => {
    const w = await openWorkspace(prisma, `gate${name}${randomUUID().slice(0, 6)}`);
    return { id: w.id, ctx: await w.member('owner', 'OWNER') };
};

/** One of a workspace is finished at a time, so two at once take two workspaces. */
async function uploads(name: string) {
    const { id, ctx } = await workspace(name);
    await again('upload', id, async (round) => {
        const upload = await send(ctx, freshBytes(LARGE), { fileName: `large-${round}.pdf` });
        return {
            about: { mib: LARGE / MIB },
            ended: async () => {
                const row = await prisma.storedUpload.findUniqueOrThrow({ where: { id: upload } });
                return ['OPEN', 'RECEIVED'].includes(row.status) ? null : `${row.status} ${row.failureCode ?? ''}`.trim();
            },
        };
    });
}

async function archives() {
    const { id, ctx } = await workspace('z');
    // Text of random bytes: it packs to about three quarters, as office files do not and scans do.
    const body = (mib: number) => Buffer.from(randomBytes(Math.floor((mib * MIB * 3) / 4)).toString('base64'));
    await again('archive', id, async (round) => {
        const zip = buildZip([{ name: 'scan.pdf', body: body(60) }, ...Array.from({ length: 36 }, (_, i) => ({ name: `folder/file-${i}.pdf`, body: body(2) }))]);
        await send(ctx, zip, { purpose: 'EVIDENCE_ARCHIVE', fileName: `evidence-${round}.zip`, mimeType: 'application/zip' });
        return {
            about: { mib: Math.round(zip.length / MIB) },
            ended: async () => {
                const [row] = await prisma.archiveImport.findMany({ where: { tenantId: id }, orderBy: { createdAt: 'desc' }, take: 1 });
                const all = await prisma.archiveImport.count({ where: { tenantId: id, endedAt: { not: null } } });
                return all >= round ? `${row.status} ${row.failureCode ?? ''} ${row.importedCount} files`.trim() : null;
            },
        };
    });
}

/** The largest document the search index reads. */
async function documents(events: QueueEvents) {
    const { id, ctx } = await workspace('d');
    await again('document', id, async () => {
        const bytes = freshBytes(20 * MIB);
        const store = getStorageProvider();
        const pathKey = `tenants/${id}/${randomUUID()}.pdf`;
        const { Readable } = await import('node:stream');
        await store.write(pathKey, Readable.from([bytes]), { mimeType: 'application/pdf', maxSizeBytes: bytes.length });
        const file = await prisma.fileRecord.create({ data: { tenantId: id, pathKey, storageProvider: store.name, originalName: 'report.pdf', mimeType: 'application/pdf', sizeBytes: bytes.length, sha256: sha256(bytes), status: 'STORED', scanStatus: 'CLEAN', uploadedByUserId: ctx.userId } });
        await prisma.evidence.create({ data: { tenantId: id, title: 'Report', type: 'FILE', fileRecordId: file.id } });
        const job = await enqueue('knowledge-index', { tenantId: id, sourceModel: 'FileRecord', sourceId: file.id });
        let how: string | null = null;
        job.waitUntilFinished(events).then((r) => { how = JSON.stringify((r as { details?: object }).details ?? r).slice(0, 300); }, (err: Error) => { how = `failed: ${err.message}`; });
        return { about: { mib: 20 }, ended: async () => how };
    });
}

async function waits(events: QueueEvents) {
    const added = new Map<string, number>();
    events.on('active', ({ jobId }) => {
        const at = added.get(jobId);
        if (at) say('wait', { ms: Date.now() - at });
        added.delete(jobId);
    });
    while (!stopped()) {
        const at = Date.now();
        const job = await enqueue('health-check', { enqueuedAt: new Date(at).toISOString() });
        added.set(job.id!, at);
        await pause(5000);
    }
    say('waiting at the end', { jobs: added.size });
}

async function main() {
    const { host, port, db } = Object.fromEntries([...new URL(process.env.REDIS_URL!).href.matchAll(/^redis:\/\/([^:]+):(\d+)\/(\d+)/g)].flatMap(([, h, p, d]) => [['host', h], ['port', Number(p)], ['db', Number(d)]])) as { host: string; port: number; db: number };
    const events = new QueueEvents(getQueue().name, { connection: { host, port, db } });
    await events.waitUntilReady();
    const mix = process.argv[2] === 'mix';
    await Promise.all([waits(events), ...(mix ? [uploads('u'), uploads('v'), archives(), documents(events)] : [])]);
}
main().then(() => process.exit(0), (err) => { say('BROKE', { message: String(err?.stack ?? err).slice(0, 2000) }); process.exit(1); });
