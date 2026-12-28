/**
 * Reading a client's file from a bucket that stops sending and keeps the
 * connection open (Infleqt Audit 6c), against the real AWS SDK: the read ends
 * by itself, or an import would keep its place in the worker for good.
 */
jest.mock('@/env', () => ({ env: {} as Record<string, string> }));
jest.mock('@/lib/audit-datasets/limits', () => ({ ...jest.requireActual('@/lib/audit-datasets/limits'), DATASET_STORE_SILENT_MS: 400 }));

import { env } from '@/env';
import { readClientFile } from '@/app-layer/services/audit-dataset-file';
import { startS3StandIn, type S3StandIn } from '../../helpers/s3-stand-in';

const FILE = { storageProvider: 's3', pathKey: 'tenants/t1/file' };
const MB = 1024 * 1024;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let store: S3StandIn;
beforeAll(async () => {
    store = await startS3StandIn('files');
    Object.assign(env, { S3_BUCKET: 'files', S3_REGION: 'auto', S3_ENDPOINT: store.url, S3_ACCESS_KEY_ID: 'id', S3_SECRET_ACCESS_KEY: 'secret' }); // pragma: allowlist secret
    store.objects.set(FILE.pathKey, { size: 2 * MB });
});
beforeEach(() => void Object.assign(store, { stallAfter: null, hungUp: 0 }));
afterAll(() => store.close());

async function read(everyChunk: () => Promise<unknown> = async () => undefined): Promise<number> {
    let bytes = 0;
    for await (const chunk of readClientFile(FILE)) {
        bytes += chunk.length;
        await everyChunk();
    }
    return bytes;
}

it.each([['never answers', -1], ['stops part way', MB]])('gives up on a store that %s, and hangs up', async (_how, stallAfter) => {
    store.stallAfter = stallAfter;
    await expect(read()).rejects.toMatchObject({ name: 'StoreSilent' });
    for (let i = 0; i < 100 && store.hungUp === 0; i++) await pause(20);
    expect(store.hungUp).toBe(1);
}, 10_000);

it('waits as long as the reader needs: only the store is timed', async () => {
    let slept = false;
    const slowly = async () => {
        if (slept) return;
        slept = true;
        await pause(900);
    };
    expect(await read(slowly)).toBe(2 * MB);
});

it('hangs up when its reader leaves', async () => {
    store.stallAfter = MB;
    for await (const chunk of readClientFile(FILE)) {
        expect(chunk.length).toBeGreaterThan(0);
        break;
    }
    for (let i = 0; i < 100 && store.hungUp === 0; i++) await pause(20);
    expect(store.hungUp).toBe(1);
});
