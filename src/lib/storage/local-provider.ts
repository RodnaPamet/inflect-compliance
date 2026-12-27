/**
 * Local Filesystem Storage Provider
 *
 * Wraps the existing local file storage logic behind the StorageProvider interface.
 * Used for development and as the default when no cloud provider is configured.
 */
import fs from 'fs/promises';
import { createReadStream, createWriteStream } from 'fs';
import path from 'path';
import crypto from 'crypto';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { env } from '@/env';
import { InternalError } from '@/lib/errors/types';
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
}
