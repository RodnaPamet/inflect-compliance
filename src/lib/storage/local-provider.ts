/**
 * Local Filesystem Storage Provider
 *
 * Wraps the existing local file storage logic behind the StorageProvider interface.
 * Used for development and as the default when no cloud provider is configured.
 */
import fs from 'fs/promises';
import { constants, createReadStream, createWriteStream } from 'fs';
import path from 'path';
import crypto from 'crypto';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { env } from '@/env';
import { InternalError } from '@/lib/errors/types';
import { PartLengthError, PartsGoneError } from './types';
import type {
    StorageProvider,
    WriteResult,
    WriteOptions,
    HeadResult,
    PrefixDeleteResult,
    ReadRange,
    DownloadUrlOptions,
    UploadUrlOptions,
    SignedUploadTarget,
    PartLayout,
    PartsRef,
    PartSpec,
} from './types';
import { assertTenantPrefix } from './tenant-prefix';

const FILE_STORAGE_ROOT = env.FILE_STORAGE_ROOT || env.UPLOAD_DIR || '/tmp/uploads';
const DEFAULT_MAX_SIZE = 50 * 1024 * 1024; // 50MB

/** The directory the local store keeps its files in. */
export const localStorageRoot = (): string => path.resolve(FILE_STORAGE_ROOT);

/**
 * Resolve absolute path safely under FILE_STORAGE_ROOT. Throws on traversal.
 */
function resolveStoragePath(pathKey: string): string {
    const root = path.resolve(FILE_STORAGE_ROOT);
    const target = path.resolve(root, pathKey);
    if (!target.startsWith(root + path.sep) && target !== root) {
        throw new Error('Path traversal detected');
    }
    return target;
}

/** Every file under a directory; none when the directory does not exist. */
async function filesUnder(dir: string): Promise<string[]> {
    try {
        const entries = await fs.readdir(dir, { recursive: true, withFileTypes: true });
        return entries.filter((e) => !e.isDirectory()).map((e) => path.join(e.parentPath, e.name));
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw err;
    }
}

function isAbsent(err: unknown): boolean {
    return (err as NodeJS.ErrnoException).code === 'ENOENT';
}

/**
 * Where an unfinished object's parts wait: a folder beside the object, so the
 * tenant's prefix covers it. In it `<n>` is a part, `<n>.joined` a part already
 * copied into `whole`, and anything else a part still arriving.
 */
function partsDir({ pathKey, ref }: PartsRef): string {
    if (!/^[0-9a-f-]{36}$/.test(ref)) throw new Error('Not a reference this store gave');
    return path.join(path.dirname(resolveStoragePath(pathKey)), `.parts-${ref}`);
}

export class LocalStorageProvider implements StorageProvider {
    readonly name = 'local' as const;

    async write(pathKey: string, source: Readable | Buffer, opts?: WriteOptions): Promise<WriteResult> {
        const finalPath = resolveStoragePath(pathKey);
        const dir = path.dirname(finalPath);
        await fs.mkdir(dir, { recursive: true });

        // Temp file: a 128-bit-random suffix, written below with `wx`
        // (exclusive create — O_EXCL, so the open FAILS rather than
        // follows an attacker-planted symlink) and mode 0o600 (so it
        // is owner-readable only). Exclusive + private temp-file
        // creation is the `js/insecure-temporary-file` mitigation —
        // the default storage root can be `/tmp/uploads` in dev.
        const tmpPath = finalPath + '.tmp.' + crypto.randomUUID();
        const hash = crypto.createHash('sha256');
        const maxSize = opts?.maxSizeBytes ?? DEFAULT_MAX_SIZE;
        let sizeBytes = 0;

        try {
            if (Buffer.isBuffer(source)) {
                hash.update(source);
                sizeBytes = source.length;
                if (sizeBytes > maxSize) {
                    throw new Error(`File size exceeds maximum allowed (${maxSize} bytes)`);
                }
                await fs.writeFile(tmpPath, source, { flag: 'wx', mode: 0o600 });
            } else {
                const writeStream = createWriteStream(tmpPath, { flags: 'wx', mode: 0o600 });
                await pipeline(
                    source,
                    async function* (src) {
                        for await (const chunk of src) {
                            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                            hash.update(buf);
                            sizeBytes += buf.length;
                            if (sizeBytes > maxSize) {
                                throw new Error(`File size exceeds maximum allowed (${maxSize} bytes)`);
                            }
                            yield buf;
                        }
                    },
                    writeStream,
                );
            }

            // Atomic rename
            await fs.rename(tmpPath, finalPath);

            return {
                sha256: hash.digest('hex'),
                sizeBytes,
            };
        } catch (err) {
            try { await fs.unlink(tmpPath); } catch { /* ignore cleanup failure */ }
            throw err;
        }
    }

    readStream(pathKey: string, range?: ReadRange): Readable {
        const absPath = resolveStoragePath(pathKey);
        return createReadStream(absPath, { start: range?.start, end: range?.end });
    }

    // A file on local disk has no address of its own: it is streamed by the
    // download of the record that holds it, which is where access is decided.
    // Callers ask for a URL only when the provider is S3.
    async createSignedDownloadUrl(_pathKey: string, _opts?: DownloadUrlOptions): Promise<string> {
        throw new InternalError('The local storage provider has no signed URL; stream the file from its own download route.');
    }

    async createSignedUploadUrl(_pathKey: string, _opts?: UploadUrlOptions): Promise<SignedUploadTarget> {
        throw new InternalError('The local storage provider has no signed URL; upload the file through the API.');
    }

    async head(pathKey: string): Promise<HeadResult> {
        const absPath = resolveStoragePath(pathKey);
        const stat = await fs.stat(absPath);
        return {
            sizeBytes: stat.size,
            lastModified: stat.mtime,
        };
    }

    async delete(pathKey: string): Promise<void> {
        const absPath = resolveStoragePath(pathKey);
        try {
            await fs.unlink(absPath);
        } catch (err: unknown) {
            if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
        }
    }

    async dropUnfinishedWrite(pathKey: string): Promise<void> {
        const { dir, base } = path.parse(resolveStoragePath(pathKey));
        const names = await fs.readdir(dir).catch((err) => { if (isAbsent(err)) return []; throw err; });
        for (const name of names) if (name.startsWith(`${base}.tmp.`)) await fs.rm(path.join(dir, name), { force: true });
    }

    async deletePrefix(prefix: string): Promise<PrefixDeleteResult> {
        assertTenantPrefix(prefix);
        const dir = resolveStoragePath(prefix);
        const files = await filesUnder(dir);
        let failed = 0;
        for (const file of files) {
            try {
                await fs.rm(file, { force: true });
            } catch {
                failed += 1;
            }
        }
        // The empty folders carry nothing, so a folder left behind is not a failure.
        if (failed === 0) await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
        return { deleted: files.length - failed, failed };
    }

    async copy(srcKey: string, destKey: string): Promise<void> {
        const srcPath = resolveStoragePath(srcKey);
        const destPath = resolveStoragePath(destKey);
        const destDir = path.dirname(destPath);
        await fs.mkdir(destDir, { recursive: true });
        await fs.copyFile(srcPath, destPath);
    }

    // ─── An object the browser sends in parts ───

    async startParts(pathKey: string): Promise<string> {
        const ref = crypto.randomUUID();
        await fs.mkdir(partsDir({ pathKey, ref }), { recursive: true, mode: 0o700 });
        return ref;
    }

    async signPart(): Promise<string> {
        throw new InternalError('The local storage provider has no signed URL; send the part through the API.');
    }

    async writePart(object: PartsRef, { partNumber, sizeBytes }: PartSpec, source: Readable): Promise<void> {
        const dir = partsDir(object);
        const arriving = path.join(dir, `${partNumber}.tmp.${crypto.randomUUID()}`);
        let received = 0;
        try {
            await pipeline(
                source,
                async function* (src) {
                    for await (const chunk of src) {
                        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                        received += buf.length;
                        if (received > sizeBytes) throw new PartLengthError();
                        yield buf;
                    }
                    if (received !== sizeBytes) throw new PartLengthError();
                },
                createWriteStream(arriving, { flags: 'wx', mode: 0o600 }),
            );
            // Whole before it counts: `<n>` appears in one step.
            await fs.rename(arriving, path.join(dir, String(partNumber)));
        } catch (err) {
            await fs.rm(arriving, { force: true }).catch(() => undefined);
            // The folder is gone: the upload was stopped or finished meanwhile.
            throw isAbsent(err) ? new PartsGoneError() : err;
        }
    }

    async listParts(object: PartsRef): Promise<PartSpec[] | null> {
        const dir = partsDir(object);
        try {
            const names = (await fs.readdir(dir)).filter((name) => /^\d+$/.test(name));
            const parts = await Promise.all(names.map(async (name) => ({ partNumber: Number(name), sizeBytes: (await fs.stat(path.join(dir, name))).size })));
            return parts.sort((a, b) => a.partNumber - b.partNumber);
        } catch (err) {
            if (isAbsent(err)) return null;
            throw err;
        }
    }

    /**
     * Copy the parts into one file, each removed once its bytes are on the disk,
     * so the join needs room for one part more and not for a second copy. A part
     * goes to its own offset and is then marked, so a join that died half way is
     * carried on, and one running twice writes the same bytes to the same place.
     */
    async joinParts(object: PartsRef, { partCount, partSizeBytes }: PartLayout): Promise<void> {
        const finalPath = resolveStoragePath(object.pathKey);
        const dir = partsDir(object);
        if (await exists(finalPath)) {
            await fs.rm(dir, { recursive: true, force: true });
            return;
        }
        const whole = path.join(dir, 'whole');
        try {
            const out = await fs.open(whole, constants.O_CREAT | constants.O_WRONLY, 0o600);
            try {
                // The same join, running twice, may have finished between the look above and
                // this open, which then made a new, empty `whole`: never put that in its place.
                if (await exists(finalPath)) return await fs.rm(dir, { recursive: true, force: true });
                for (let n = 1; n <= partCount; n++) {
                    await joinPart(out, path.join(dir, String(n)), (n - 1) * partSizeBytes);
                }
            } finally {
                await out.close();
            }
            await fs.rename(whole, finalPath);
        } catch (err) {
            // Absent because the same join, running twice, has finished it; or gone.
            if (!isAbsent(err)) throw err;
            if (!(await exists(finalPath))) throw new PartsGoneError();
        }
        await fs.rm(dir, { recursive: true, force: true });
    }

    async dropParts(object: PartsRef): Promise<void> {
        await fs.rm(partsDir(object), { recursive: true, force: true });
    }

    async diskSpace(): Promise<{ freeBytes: number; totalBytes: number }> {
        await fs.mkdir(path.resolve(FILE_STORAGE_ROOT), { recursive: true });
        const disk = await fs.statfs(path.resolve(FILE_STORAGE_ROOT));
        return { freeBytes: disk.bavail * disk.bsize, totalBytes: disk.blocks * disk.bsize };
    }
}

async function exists(file: string): Promise<boolean> {
    try {
        await fs.stat(file);
        return true;
    } catch (err) {
        if (isAbsent(err)) return false;
        throw err;
    }
}

/** Copy one part to its place in the whole, then let its own bytes go. */
async function joinPart(out: fs.FileHandle, part: string, offset: number): Promise<void> {
    const joined = `${part}.joined`;
    try {
        let at = offset;
        for await (const chunk of createReadStream(part) as AsyncIterable<Buffer>) {
            for (let from = 0; from < chunk.length;) from += (await out.write(chunk, from, chunk.length - from, at + from)).bytesWritten;
            at += chunk.length;
        }
        // On the disk first: a part let go before its bytes are safe would be lost with the machine.
        await out.datasync();
        await fs.rename(part, joined);
        await fs.truncate(joined, 0);
    } catch (err) {
        // Let go already: by this join before it died, or by the same one running twice.
        if (!isAbsent(err) || !(await exists(joined))) throw err;
    }
}
