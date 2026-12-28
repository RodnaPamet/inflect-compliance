/**
 * Storage backward-compatibility layer.
 *
 * This file re-exports everything from the new storage abstraction at @/lib/storage/index.
 * Existing imports of '@/lib/storage' continue to work unchanged.
 *
 * For new code, prefer:
 *   import { getStorageProvider, generatePathKey } from '@/lib/storage';
 *
 * Legacy functions (resolveStoragePath, streamWriteFile, deleteStoredFile)
 * are preserved below and delegate to the local provider for backward compat.
 */

// ─── Re-export new abstraction ───
export {
    // Factory
    getStorageProvider,
    resetStorageProvider,
    getProviderByName,
    storageProvidersInReach,
    findObjectByKey,
    deleteObjectByKey,
    replaceObjectByKey,
    deleteStoredObject,
    // Path utils
    generatePathKey,
    buildTenantObjectKey,
    buildStatutoryObjectKey,
    sanitizeFileName,
    // Key guards
    assertTenantKey,
    tenantObjectPrefix,
    parseTenantKey,
    // Validation
    FILE_MAX_SIZE_BYTES,
    FILE_MAX_SIZE_DEFAULT_BYTES,
    FILE_ALLOWED_MIME,
    isAllowedMime,
    isAllowedSize,
    validateFile,
} from './storage/index';

export type {
    StorageProvider,
    StorageProviderType,
    WriteResult,
    WriteOptions,
    HeadResult,
    ReadRange,
    DownloadUrlOptions,
    UploadUrlOptions,
    SignedUploadTarget,
} from './storage/types';

export type { StorageDomain } from './storage/index';

// ─── Legacy re-exports (delegate to local provider) ───

import fs from 'fs/promises';
import path from 'path';
import crypto from 'crypto';
import { Readable } from 'stream';
import { env } from '@/env';

const FILE_STORAGE_ROOT = env.FILE_STORAGE_ROOT || env.UPLOAD_DIR;
export { FILE_STORAGE_ROOT };

/** @deprecated The local provider resolves its own keys. */
export function resolveStoragePath(pathKey: string): string {
    const root = path.resolve(FILE_STORAGE_ROOT);
    const target = path.resolve(root, pathKey);
    if (!target.startsWith(root + path.sep) && target !== root) {
        throw new Error('Path traversal detected');
    }
    return target;
}

/** @deprecated Use getStorageProvider().write(pathKey, source) */
export async function streamWriteFile(
    pathKey: string,
    source: Readable | Buffer,
): Promise<{ sha256: string; sizeBytes: number; finalPath: string }> {
    const { LocalStorageProvider } = await import('./storage/local-provider');
    const local = new LocalStorageProvider();
    const result = await local.write(pathKey, source);
    return { ...result, finalPath: resolveStoragePath(pathKey) };
}

/** @deprecated Use getStorageProvider().delete(pathKey) */
export async function deleteStoredFile(pathKey: string): Promise<void> {
    const absPath = resolveStoragePath(pathKey);
    try {
        await fs.unlink(absPath);
    } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
}

// R5-P1 #2 — the deprecated `uploadFile(file)` helper was removed. It wrote to
// a FLAT, non-tenant-prefixed local path (ignoring STORAGE_PROVIDER=s3), created
// no FileRecord, so `assertTenantKey` could never pass on
// its keys. Its only caller (createEvidence's `data.file` branch) is gone. Use
// `getStorageProvider().write()` with a tenant-prefixed `generatePathKey()`.
