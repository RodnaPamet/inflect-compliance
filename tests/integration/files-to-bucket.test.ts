/**
 * Moving stored files from the server's disk to the bucket
 * (`scripts/files-to-bucket.ts`), against a real database, a real disk and a
 * store that keeps and answers the real bytes.
 *
 * What must hold is that no file is ever lost: nothing on the disk goes before
 * the same bytes are proved in the bucket, nothing in the bucket is written over,
 * and a record points at the bucket only once its own size and hash are there.
 */
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Prisma, type PrismaClient } from '@prisma/client';

const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'files-to-bucket-'));
const SETTINGS: Record<string, string | undefined> = {
    // Read when the local store is loaded, so set before anything imports it.
    FILE_STORAGE_ROOT: ROOT, PM_FILE_UPLOAD_STAGING_PATH: path.join(ROOT, 'pm-staging'),
    STORAGE_PROVIDER: 'local', S3_BUCKET: 'files', S3_REGION: 'auto', S3_ACCESS_KEY_ID: 'id', S3_SECRET_ACCESS_KEY: 'secret', S3_ENDPOINT: undefined,
};
const saved = Object.fromEntries(Object.keys(SETTINGS).map((name) => [name, process.env[name]]));
for (const [name, value] of Object.entries(SETTINGS)) if (value !== undefined) process.env[name] = value;

const { filesToBucket, main, MOVED, NOT_MOVED } = require('../../scripts/files-to-bucket') as typeof import('../../scripts/files-to-bucket');
const { deleteStoredObject, getProviderByName, replaceObjectByKey, resetStorageProvider } = require('@/lib/storage') as typeof import('@/lib/storage');
const { uploadOwnAvatar } = require('@/lib/account/avatar') as typeof import('@/lib/account/avatar');
const { deleteQueuedObjects } = require('@/app-layer/usecases/pm/file-sweep') as typeof import('@/app-layer/usecases/pm/file-sweep');
const { prismaTestClient } = require('../helpers/db') as typeof import('../helpers/db');
const { startS3StandIn } = require('../helpers/s3-stand-in') as typeof import('../helpers/s3-stand-in');
const { encryptField, hashForLookup } = require('@/lib/security/encryption') as typeof import('@/lib/security/encryption');

const prisma: PrismaClient = prismaTestClient();
const TENANT = `ftb-${randomUUID().slice(0, 8)}`;
const EMAIL = `${TENANT}@files.test`;
const DAY = 86_400_000;
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
let store: Awaited<ReturnType<typeof startS3StandIn>>;
let userId = '';

const disk = (key: string) => path.join(ROOT, key);
function onDisk(key: string, bytes: Buffer | string, ageDays = 0): Buffer {
    const body = Buffer.from(bytes);
    fs.mkdirSync(path.dirname(disk(key)), { recursive: true });
    fs.writeFileSync(disk(key), body);
    const at = new Date(Date.now() - ageDays * DAY);
    fs.utimesSync(disk(key), at, at);
    return body;
}
function inBucket(key: string, bytes: Buffer): void {
    store.objects.set(key, { size: bytes.length, sha256: sha(bytes) });
    store.content.set(key, bytes);
}
const key = (name: string) => `tenants/${TENANT}/evidence/2026/12/${randomUUID()}_${name}`;

async function record(pathKey: string, bytes: Buffer, over: Partial<Prisma.FileRecordUncheckedCreateInput> = {}): Promise<string> {
    const { id } = await prisma.fileRecord.create({
        data: {
            tenantId: TENANT, pathKey, originalName: 'a.pdf', mimeType: 'application/pdf', sizeBytes: bytes.length, sha256: sha(bytes),
            status: 'STORED', storageProvider: 'local', uploadedByUserId: userId, ...over,
        },
    });
    return id;
}
const storeOf = async (id: string) => (await prisma.fileRecord.findUniqueOrThrow({ where: { id } })).storageProvider;

/** One project module file, on the disk with its thumbnail and preview. */
async function moduleFile(): Promise<{ id: string; keys: string[] }> {
    const id = `ftb${randomUUID().replace(/-/g, '')}`;
    const now = new Date();
    const month = `${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
    const keys = [`tenants/${TENANT}/pm-files/${month}/${id}`, `tenants/${TENANT}/pm-derived/${month}/${id}.thumbnail`, `tenants/${TENANT}/pm-derived/${month}/${id}.preview`];
    const [body] = keys.map((k) => onDisk(k, `bytes of ${k}`));
    await prisma.storedFile.create({
        data: {
            id, tenantId: TENANT, provider: 'LOCAL', fileName: encryptField('a.png'), byteCount: BigInt(body.length), uploadedByUserId: userId, createdAt: now,
            check: 'CLEAN', checkedAt: now, checkEngine: 'test', contentType: 'image/png', sha256: sha(body), storageKey: keys[0], thumbnailKey: keys[1], previewKey: keys[2], imageWidth: 1, imageHeight: 1,
        },
    });
    return { id, keys };
}

async function go(step: 'copy' | 'rows' | 'remove-local', confirm = true, more: { minutes?: number; now?: () => number } = {}) {
    const lines: string[] = [];
    const code = await filesToBucket(step, { confirm, out: (line) => lines.push(line), ...more });
    return { code, lines, text: lines.join('\n'), result: lines[lines.length - 1] };
}

beforeAll(async () => {
    await prisma.tenant.create({ data: { id: TENANT, name: TENANT, slug: TENANT } });
    userId = (await prisma.user.create({ data: { email: EMAIL, emailHash: hashForLookup(EMAIL) } })).id;
});
beforeEach(async () => {
    store = await startS3StandIn('files');
    Object.assign(process.env, { S3_ENDPOINT: store.url, STORAGE_PROVIDER: 'local' });
    resetStorageProvider();
});
afterEach(async () => {
    await store.close();
    await prisma.$executeRawUnsafe('DELETE FROM "FileRecord" WHERE "tenantId" = $1', TENANT);
    await prisma.$executeRawUnsafe('DELETE FROM "pm"."StoredFile" WHERE "tenantId" = $1', TENANT);
    await prisma.$executeRawUnsafe('DELETE FROM "pm"."StoredFileRemoval" WHERE "tenantId" = $1', TENANT);
    for (const name of fs.readdirSync(ROOT)) fs.rmSync(path.join(ROOT, name), { recursive: true, force: true });
});
afterAll(async () => {
    await prisma.$executeRawUnsafe('DELETE FROM "Tenant" WHERE "id" = $1', TENANT);
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
    fs.rmSync(ROOT, { recursive: true, force: true });
    for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
});

describe('which tables it covers', () => {
    it('every column of the schema that names a store is moved, or left with a reason', () => {
        const naming = Prisma.dmmf.datamodel.models.flatMap((m) =>
            m.fields.filter((f) => f.type === 'FileStore' || f.name === 'storageProvider').map((f) => [m.name, f.name] as const));
        expect(naming.length).toBeGreaterThan(1);
        expect(naming.filter(([model, field]) => (MOVED as Record<string, string>)[model] !== field && !NOT_MOVED[model])).toEqual([]);
        expect(Object.entries(MOVED).filter(([model, field]) => !naming.some(([m, f]) => m === model && f === field))).toEqual([]);
    });

    it('row security lets the program’s own role see and change every row of them', async () => {
        const rows = await prisma.$queryRaw<Array<{ tablename: string }>>`
            SELECT DISTINCT "tablename" FROM pg_policies WHERE "policyname" = 'superuser_bypass' AND "cmd" = 'ALL' AND "tablename" = ANY(${Object.keys(MOVED)})`;
        expect(rows.map((r) => r.tablename).sort()).toEqual(Object.keys(MOVED).sort());
    });
});

describe('copy', () => {
    it('puts every kind of file in the bucket under its own key, with its type, and leaves the disk as it was', async () => {
        const evidence = key('a.pdf');
        await record(evidence, onDisk(evidence, 'evidence'), { mimeType: 'application/pdf' });
        const large = `statutory/${TENANT}/2026/12/${randomUUID()}_bill.pdf`;
        onDisk(large, Buffer.alloc(9 * 1024 * 1024, 7));
        onDisk(`avatars/${userId}.webp`, 'photo');
        const attached = await moduleFile();
        const all = [evidence, large, `avatars/${userId}.webp`, ...attached.keys];

        const report = await go('copy', false);
        expect(report).toMatchObject({ code: 0, result: expect.stringContaining('6 (9.0 MB) would be copied. Nothing was changed.') });
        expect(store.seen.filter((r) => r.method !== 'HEAD')).toEqual([]);

        const done = await go('copy');
        expect(done).toMatchObject({ code: 0, result: '[files-to-bucket] RESULT: every file on the disk is in the bucket' });
        for (const k of all) expect([k, sha(store.content.get(k)!)]).toEqual([k, sha(fs.readFileSync(disk(k)))]);
        const typeOf = (k: string) => store.seen.find((r) => ['PUT', 'POST'].includes(r.method) && r.key === k)?.headers['content-type'];
        expect([typeOf(evidence), typeOf(attached.keys[0]), typeOf(attached.keys[1]), typeOf(`avatars/${userId}.webp`)]).toEqual(['application/pdf', 'image/png', 'image/webp', 'image/webp']);
        expect(store.seen.filter((r) => r.method === 'DELETE')).toEqual([]);

        // Again: nothing is written, and what is there is compared.
        store.seen.length = 0;
        const again = await go('copy');
        expect(again).toMatchObject({ code: 0, text: expect.stringContaining('same size: 6; compared byte for byte: 6') });
        expect(store.seen.filter((r) => !['HEAD', 'GET'].includes(r.method))).toEqual([]);
    });

    it('leaves out what is not a stored file yet: staging, a store’s working folder, a write in progress', async () => {
        onDisk('pm-staging/upload-1', 'x');
        onDisk(`tenants/${TENANT}/evidence/2026/12/.parts-${randomUUID()}/1`, 'x');
        onDisk(`${key('a.pdf')}.tmp.${randomUUID()}`, 'x');
        expect(await go('copy')).toMatchObject({ code: 0, result: expect.stringContaining('no stored file on the disk') });
        expect(store.objects.size).toBe(0);
    });

    it('never writes over an object, and says when one is not the same', async () => {
        const [size, content] = [key('size'), key('content')];
        onDisk(size, 'twelve bytes');
        onDisk(content, 'the disk’s');
        inBucket(size, Buffer.from('short'));
        inBucket(content, Buffer.from('the other!!!'.slice(0, Buffer.byteLength('the disk’s'))));
        const done = await go('copy');
        expect(done).toMatchObject({ code: 1, text: expect.stringContaining('OTHER content: 2') });
        expect(store.seen.filter((r) => !['HEAD', 'GET'].includes(r.method))).toEqual([]);
    });

    it('takes back a copy that did not read back the same', async () => {
        const k = key('a.pdf');
        onDisk(k, 'whole');
        const real = store.content.set.bind(store.content);
        store.content.set = (name, bytes) => real(name, name === k ? Buffer.from('hole!') : bytes);
        expect(await go('copy')).toMatchObject({ code: 1, text: expect.stringContaining('taken back') });
        expect(store.objects.has(k)).toBe(false);
        expect(fs.readFileSync(disk(k), 'utf8')).toBe('whole');
    });

    it('takes back a copy of a file somebody deleted while it was being copied', async () => {
        const k = key('a.pdf');
        onDisk(k, 'deleted meanwhile');
        const real = store.content.set.bind(store.content);
        store.content.set = (name, bytes) => { fs.rmSync(disk(k)); return real(name, bytes); };
        expect((await go('copy')).code).toBe(1);
        expect(store.objects.has(k)).toBe(false);
    });

    it('goes on after a failure, and the next run finishes it; a run whose time is up says so', async () => {
        const keys = [key('1'), key('2'), key('3')];
        for (const k of keys) onDisk(k, k);
        store.failNext = { method: 'PUT', status: 403 };
        const first = await go('copy');
        expect(first).toMatchObject({ code: 1, text: expect.stringMatching(/failed: 1 x \w+ 403/) });
        expect(store.objects.size).toBe(2);
        store.objects.clear();
        expect(await go('copy', true, { minutes: 0 })).toMatchObject({ code: 1, result: expect.stringContaining('NOT FINISHED') });
        expect(store.objects.size).toBe(0);
        expect((await go('copy')).code).toBe(0);
        expect(store.objects.size).toBe(3);
    });

    it('prints no key, name or id', async () => {
        const k = key('salary-ivanov.pdf');
        await record(k, onDisk(k, 'x'));
        store.failNext = { method: 'HEAD', status: 500 };
        const said = (await go('copy')).text + (await go('copy')).text;
        for (const secret of ['ivanov', TENANT, 'evidence', store.url]) expect(said).not.toContain(secret);
    });
});

describe('rows', () => {
    beforeEach(() => { process.env.STORAGE_PROVIDER = 's3'; });

    it('refuses while new files still go to the disk', async () => {
        process.env.STORAGE_PROVIDER = 'local';
        const k = key('a.pdf');
        const bytes = onDisk(k, 'x');
        const id = await record(k, bytes);
        inBucket(k, bytes);
        expect(await go('rows')).toMatchObject({ code: 1, result: expect.stringContaining('refused') });
        expect(await storeOf(id)).toBe('local');
    });

    it('points a record at the bucket only where the bucket holds its size and its hash', async () => {
        const file = async (inTheBucket: (bytes: Buffer) => Buffer | null) => {
            const k = key('a.pdf');
            const bytes = onDisk(k, `body of ${k}`);
            const there = inTheBucket(bytes);
            if (there) inBucket(k, there);
            return record(k, bytes);
        };
        const same = await file((b) => b);
        const absent = await file(() => null);
        const shorter = await file((b) => b.subarray(1));
        const altered = await file((b) => Buffer.from(b).fill(0, 0, 1));
        // Its bytes were deleted long ago: there is nothing to move and nothing to lose.
        const gone = await record(key('gone.pdf'), Buffer.from('gone'), { status: 'DELETED', deletedAt: new Date() });

        const report = await go('rows', false);
        expect(report.text).toContain('FileRecord: 2 can be moved (same size in the bucket); 1 not in the bucket yet; 1 differ');
        expect(await storeOf(same)).toBe('local');

        const done = await go('rows');
        expect(done).toMatchObject({ code: 1, result: expect.stringContaining('3 record(s) still name the disk') });
        expect(await Promise.all([same, absent, shorter, altered, gone].map(storeOf))).toEqual(['s3', 'local', 'local', 'local', 'local']);
        expect((await prisma.fileRecord.findUniqueOrThrow({ where: { id: same } })).bucket).toBe('files');
    });

    it('moves a project module file only with both of its derived copies', async () => {
        const whole = await moduleFile();
        const half = await moduleFile();
        process.env.STORAGE_PROVIDER = 'local';
        await go('copy');
        process.env.STORAGE_PROVIDER = 's3';
        store.objects.delete(half.keys[2]);
        expect((await go('rows')).code).toBe(1);
        const providers = await prisma.storedFile.findMany({ where: { tenantId: TENANT }, select: { id: true, provider: true } });
        expect(Object.fromEntries(providers.map((p) => [p.id, p.provider]))).toEqual({ [whole.id]: 'S3', [half.id]: 'LOCAL' });
    });

    it('a row changed since it was read is left for the next run', async () => {
        const k = key('a.pdf');
        const bytes = onDisk(k, 'x');
        const id = await record(k, bytes);
        inBucket(k, bytes);
        // Somebody replaces the hash after the row was read: held uncommitted until
        // the program asks for the object, which it does with the row in hand.
        let commit = () => undefined as void;
        const asked = new Promise<void>((resolve) => { commit = resolve; });
        let locked = () => undefined as void;
        const isLocked = new Promise<void>((resolve) => { locked = resolve; });
        const change = prisma.$transaction(async (tx) => {
            await tx.fileRecord.update({ where: { id }, data: { sha256: 'f'.repeat(64) } });
            locked();
            await asked;
        });
        await isLocked;
        const real = store.content.get.bind(store.content);
        store.content.get = (name) => { commit(); return real(name); };
        const done = await go('rows');
        await change;
        expect(await storeOf(id)).toBe('local');
        expect(done.code).toBe(1);
    });

    it('covers more than one page of rows', async () => {
        const keys = Array.from({ length: 205 }, () => key('p'));
        await prisma.fileRecord.createMany({
            data: keys.map((pathKey) => ({ tenantId: TENANT, pathKey, originalName: 'p', mimeType: 'text/plain', sizeBytes: 1, sha256: sha(Buffer.from('p')), status: 'STORED' as const, storageProvider: 'local', uploadedByUserId: userId })),
        });
        for (const k of keys) { onDisk(k, 'p'); inBucket(k, Buffer.from('p')); }
        expect((await go('rows')).code).toBe(0);
        expect(await prisma.fileRecord.count({ where: { tenantId: TENANT, storageProvider: 's3' } })).toBe(205);
    });
});

describe('the database’s own hold on a project module file’s store', () => {
    const set = (id: string, provider: string, more = '') => `UPDATE "pm"."StoredFile" SET "provider" = '${provider}'${more} WHERE "id" = '${id}'`;
    it('admits the disk to the bucket once, alone, and never from a request', async () => {
        const { id } = await moduleFile();
        await expect(prisma.$executeRawUnsafe(set(id, 'S3', `, "byteCount" = 1`))).rejects.toThrow(/never change/);
        await expect(prisma.$executeRawUnsafe(set(id, 'S3', `, "thumbnailKey" = NULL`))).rejects.toThrow(/never change/);
        await expect(prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe('SET LOCAL ROLE app_user');
            await tx.$executeRawUnsafe(`SELECT set_config('app.tenant_id', '${TENANT}', true), set_config('app.held_modules', 'PM', true)`);
            await tx.$executeRawUnsafe(set(id, 'S3'));
        })).rejects.toThrow(/never change/);
        expect(await prisma.$executeRawUnsafe(set(id, 'S3'))).toBe(1);
        await expect(prisma.$executeRawUnsafe(set(id, 'LOCAL'))).rejects.toThrow(/never change/);
    });
});

describe('remove-local', () => {
    beforeEach(() => { process.env.STORAGE_PROVIDER = 's3'; });

    it('removes only what the bucket holds the same, once every file on the disk is 30 days old', async () => {
        const moved = key('moved.pdf');
        const other = key('other.pdf');
        const alone = key('alone.pdf');
        const bytes = onDisk(moved, 'moved', 31);
        const body = onDisk(other, 'other', 31);
        onDisk(alone, 'alone', 31);
        inBucket(moved, bytes);
        inBucket(other, Buffer.from(body).fill(0, 0, 1));
        await record(moved, bytes, { storageProvider: 's3' });
        expect((await go('remove-local', false)).code).toBe(1);
        expect(fs.existsSync(disk(moved))).toBe(true);

        const done = await go('remove-local');
        expect(done).toMatchObject({ code: 1, text: expect.stringContaining('kept on the disk, because the bucket does not hold the same: 2') });
        expect([moved, other, alone].map((k) => fs.existsSync(disk(k)))).toEqual([false, true, true]);
    });

    it.each([
        ['new files still go to the disk', 31, 's3', 'local'],
        ['1 record(s) still name the disk', 31, 'local', 's3'],
        ['the newest file on the disk is 29 day(s) old', 29.5, 's3', 's3'],
    ])('refuses, and removes nothing: %s', async (why, age, recorded, setting) => {
        process.env.STORAGE_PROVIDER = setting;
        const k = key('a.pdf');
        const bytes = onDisk(k, 'x', age);
        inBucket(k, bytes);
        await record(k, bytes, { storageProvider: recorded });
        expect(await go('remove-local')).toMatchObject({ code: 1, result: expect.stringContaining(why) });
        expect(fs.existsSync(disk(k))).toBe(true);
    });
});

describe('while a file has a copy in both places', () => {
    it('a deleted file goes from both, whichever its record names', async () => {
        for (const recorded of ['local', 's3'] as const) {
            const k = key('a.pdf');
            inBucket(k, onDisk(k, 'x'));
            await deleteStoredObject(k, recorded);
            expect([recorded, fs.existsSync(disk(k)), store.objects.has(k)]).toEqual([recorded, false, false]);
        }
    });

    it('a store that cannot delete makes the whole delete a failure, to be tried again', async () => {
        const k = key('a.pdf');
        inBucket(k, onDisk(k, 'x'));
        store.failNext = { method: 'DELETE', status: 403 };
        await expect(deleteStoredObject(k, 'local')).rejects.toThrow();
    });

    it('a new photo leaves no older one in the other store', async () => {
        const k = `avatars/${userId}.webp`;
        inBucket(k, Buffer.from('old photo'));
        await replaceObjectByKey(k, { avatarOf: userId }, Buffer.from('new photo'));
        expect(store.objects.has(k)).toBe(false);
        expect((await getProviderByName('local').head(k)).sizeBytes).toBe(9);
    });
});

/** From the first `apply` with the key on the server until files-copy has run. */
describe('while the bucket is in reach and holds nothing yet', () => {
    it('a first profile photo is stored and shown', async () => {
        const photo = Buffer.concat([Buffer.from('RIFF0000WEBP', 'latin1'), Buffer.alloc(32)]);
        await uploadOwnAvatar(userId, photo);
        expect(fs.readFileSync(disk(`avatars/${userId}.webp`))).toEqual(photo);
        expect(await prisma.user.findUniqueOrThrow({ where: { id: userId } })).toMatchObject({ image: `/api/account/avatar/${userId}` });
        expect(store.seen.map((r) => r.method)).toEqual(['DELETE']);
    });

    it('a removed project module file leaves the queue', async () => {
        const { keys } = await moduleFile();
        const queued = keys.map((storageKey, i) => ({ id: BigInt(i + 1), storageKey, provider: 'LOCAL' as const }));
        expect(await deleteQueuedObjects(TENANT, queued)).toEqual(queued.map((r) => r.id));
        expect(keys.filter((k) => fs.existsSync(disk(k)))).toEqual([]);
    });
});

it('takes the three steps and one flag, and nothing else', async () => {
    const said = jest.spyOn(console, 'info').mockImplementation(() => undefined);
    try {
        expect(await main(['delete'])).toBe(2);
        expect(await main(['copy', '--confirm', '--force'])).toBe(2);
        expect(await main([])).toBe(2);
        expect(said.mock.calls.every(([line]) => String(line).startsWith('[files-to-bucket] RESULT: refused'))).toBe(true);
    } finally {
        said.mockRestore();
    }
});
