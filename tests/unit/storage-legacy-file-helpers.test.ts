/**
 * The deprecated local-file helpers in `@/lib/storage`, run against a real
 * temporary directory named by UPLOAD_DIR (FILE_STORAGE_ROOT unset): the
 * MIME type `getFile` reports per extension, and which unlink failures
 * `deleteStoredFile` swallows.
 */
import fs from 'fs';
import os from 'os';
import path from 'path';

type StorageModule = typeof import('@/lib/storage');

const OLD_ENV = process.env;
let dir: string;
let storage: StorageModule;

beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-storage-'));
    process.env = { ...OLD_ENV, NODE_ENV: 'test', UPLOAD_DIR: dir };
    delete process.env.FILE_STORAGE_ROOT;
    await jest.isolateModulesAsync(async () => {
        storage = await import('@/lib/storage');
    });
});

afterAll(() => {
    process.env = OLD_ENV;
    fs.rmSync(dir, { recursive: true, force: true });
});

describe('the storage root', () => {
    it('falls back to UPLOAD_DIR when FILE_STORAGE_ROOT is unset', () => {
        expect(storage.FILE_STORAGE_ROOT).toBe(dir);
        expect(storage.resolveStoragePath('a/b.txt')).toBe(path.join(dir, 'a', 'b.txt'));
    });

    it('refuses a key that climbs out of the root', () => {
        expect(() => storage.resolveStoragePath('../outside.txt')).toThrow('Path traversal detected');
    });
});

describe('getFile', () => {
    it.each([
        ['report.pdf', 'application/pdf'],
        ['diagram.PNG', 'image/png'],
        ['photo.jpg', 'image/jpeg'],
        ['photo.jpeg', 'image/jpeg'],
        ['export.csv', 'text/csv'],
        ['memo.doc', 'application/msword'],
        ['memo.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
        ['blob.bin', 'application/octet-stream'],
    ])('serves %s as %s', async (name, mimeType) => {
        fs.writeFileSync(path.join(dir, name), `contents of ${name}`);
        const file = await storage.getFile(name);
        expect(file).toEqual({ buffer: Buffer.from(`contents of ${name}`), mimeType, name });
    });

    it('answers null for a file that does not exist', async () => {
        await expect(storage.getFile('absent.pdf')).resolves.toBeNull();
    });
});

describe('deleteStoredFile', () => {
    it('removes a stored file', async () => {
        fs.writeFileSync(path.join(dir, 'gone.txt'), 'x');
        await storage.deleteStoredFile('gone.txt');
        expect(fs.existsSync(path.join(dir, 'gone.txt'))).toBe(false);
    });

    it('treats a file that is already gone as deleted', async () => {
        await expect(storage.deleteStoredFile('never-there.txt')).resolves.toBeUndefined();
    });

    it('rethrows any other unlink failure', async () => {
        fs.mkdirSync(path.join(dir, 'a-directory'));
        const err: unknown = await storage.deleteStoredFile('a-directory').catch((e: unknown) => e);
        // fs errors come from Node's realm, so they are matched by shape.
        expect(err).toMatchObject({ syscall: 'unlink' });
        expect(err).not.toMatchObject({ code: 'ENOENT' });
        expect(fs.existsSync(path.join(dir, 'a-directory'))).toBe(true);
    });
});
