/**
 * The local store makes one file of its parts, and a join that died half way is
 * carried on without losing or repeating a byte, in the room of one file.
 */
process.env.FILE_STORAGE_ROOT = `/tmp/local-store-parts-${process.pid}`;

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';

import { LocalStorageProvider } from '@/lib/storage/local-provider';

const ROOT = process.env.FILE_STORAGE_ROOT!;
const store = new LocalStorageProvider();
const PART = 100_000;
const bytes = crypto.randomBytes(PART * 4 + 7);
const layout = { partCount: 5, partSizeBytes: PART };
let n = 0;

const part = (i: number) => bytes.subarray((i - 1) * PART, i * PART);
async function sentObject() {
    const pathKey = `tenants/t/evidence/${(n += 1)}/file.bin`;
    const object = { pathKey, ref: await store.startParts(pathKey) };
    for (let i = 1; i <= 5; i++) await store.writePart(object, { partNumber: i, sizeBytes: part(i).length }, Readable.from([part(i)]));
    return object;
}
const joined = (pathKey: string) => fs.readFile(path.join(ROOT, pathKey));
const diskUse = async (dir: string) => {
    let total = 0;
    for (const name of await fs.readdir(dir, { recursive: true })) total += (await fs.stat(path.join(dir, name))).isFile() ? (await fs.stat(path.join(dir, name))).size : 0;
    return total;
};

afterEach(() => jest.restoreAllMocks());
afterAll(() => fs.rm(ROOT, { recursive: true, force: true }));

it('makes the file, and leaves nothing beside it', async () => {
    const object = await sentObject();
    await store.joinParts(object, layout);
    expect((await joined(object.pathKey)).equals(bytes)).toBe(true);
    expect(await fs.readdir(path.join(ROOT, path.dirname(object.pathKey)))).toEqual(['file.bin']);
    await store.joinParts(object, layout);
    expect((await joined(object.pathKey)).equals(bytes)).toBe(true);
});

// Each rename is one step: five parts let go, then the whole put in its place.
it.each([1, 2, 3, 4, 5, 6])('carries on after dying at step %i, never needing room for a second copy', async (step) => {
    const object = await sentObject();
    const rename = fs.rename;
    let at = 0;
    let most = 0;
    jest.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
        most = Math.max(most, await diskUse(path.join(ROOT, path.dirname(object.pathKey))));
        if ((at += 1) === step) throw new Error('died');
        await rename(from, to);
    });
    await expect(store.joinParts(object, layout)).rejects.toThrow('died');
    await store.joinParts(object, layout);
    expect((await joined(object.pathKey)).equals(bytes)).toBe(true);
    expect(most).toBeLessThanOrEqual(bytes.length + PART);
});

it('makes one whole file when two joins run at once', async () => {
    const object = await sentObject();
    await Promise.all([store.joinParts(object, layout), store.joinParts(object, layout)]);
    expect((await joined(object.pathKey)).equals(bytes)).toBe(true);
});

it('never puts an empty file in the place of a finished one', async () => {
    const object = await sentObject();
    // The second join looks before the first has finished, and opens after.
    const open = fs.open.bind(fs);
    const rm = fs.rm.bind(fs);
    let letGo = () => {};
    const cleaned = new Promise<void>((resolve) => { letGo = resolve; });
    let done = () => {};
    const placed = new Promise<void>((resolve) => { done = resolve; });
    let looked = () => {};
    const waits = new Promise<void>((resolve) => { looked = resolve; });
    jest.spyOn(fs, 'open').mockImplementationOnce(async (...args) => { looked(); await placed; return open(...args); });
    jest.spyOn(fs, 'rm').mockImplementationOnce(async (...args) => { done(); await cleaned; return rm(...args); });
    const late = store.joinParts(object, layout);
    // Started together, either may be the first to open: then the wrong one waits, for ever.
    await waits;
    const first = store.joinParts(object, layout);
    await late;
    letGo();
    await first;
    expect((await joined(object.pathKey)).equals(bytes)).toBe(true);
    expect(await fs.readdir(path.join(ROOT, path.dirname(object.pathKey)))).toEqual(['file.bin']);
});

it('keeps the last sending of a part, and none that was cut short', async () => {
    const pathKey = 'tenants/t/evidence/again/file.bin';
    const object = { pathKey, ref: await store.startParts(pathKey) };
    const spec = { partNumber: 1, sizeBytes: 5 };
    await store.writePart(object, spec, Readable.from([Buffer.from('first')]));
    await store.writePart(object, spec, Readable.from([Buffer.from('later')]));
    for (const wrong of ['four', 'sixsix']) await expect(store.writePart(object, spec, Readable.from([Buffer.from(wrong)]))).rejects.toThrow('declared length');
    await store.joinParts(object, { partCount: 1, partSizeBytes: 100 });
    expect((await joined(pathKey)).toString()).toBe('later');
});

it('says when there is nothing to join', async () => {
    const object = await sentObject();
    await store.dropParts(object);
    expect(await store.listParts(object)).toBeNull();
    await expect(store.joinParts(object, layout)).rejects.toMatchObject({ name: 'PartsGoneError' });
    await expect(store.writePart(object, { partNumber: 1, sizeBytes: 1 }, Readable.from(['x']))).rejects.toMatchObject({ name: 'PartsGoneError' });
});

it('takes no reference it did not give', async () => {
    await expect(store.dropParts({ pathKey: 'tenants/t/evidence/x/file.bin', ref: '../../other' })).rejects.toThrow('Not a reference');
});
