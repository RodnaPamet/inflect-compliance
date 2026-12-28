/**
 * Storage Provider Factory
 *
 * Central entry point for all file storage operations.
 * Selects local or S3 provider based on STORAGE_PROVIDER env var.
 *
 * Usage:
 *   import { getStorageProvider, generatePathKey } from '@/lib/storage';
 *   const storage = getStorageProvider();
 *   const key = generatePathKey(tenantId, 'report.pdf');
 *   const result = await storage.write(key, buffer, { mimeType: 'application/pdf' });
 */
import crypto from 'crypto';
import type { Readable } from 'stream';
import { env } from '@/env';
import { logger } from '@/lib/observability/logger';
import { badRequest, tenantIsolationViolation } from '@/lib/errors/types';
import type { HeadResult, ReadRange, StorageProvider, StorageProviderType, WriteOptions } from './types';
import { isTenantPrefix } from './tenant-prefix';

// Re-export types for consumers
export type {
    StorageProvider,
    StorageProviderType,
    WriteResult,
    WriteOptions,
    HeadResult,
    ReadRange,
    PrefixDeleteResult,
    DownloadUrlOptions,
    UploadUrlOptions,
    SignedUploadTarget,
} from './types';

// ─── Provider Singleton ───

let _provider: StorageProvider | null = null;

/**
 * Get the configured storage provider (singleton).
 *
 * Default: **'s3'** when STORAGE_PROVIDER is not set. This docblock said
 * `'local'` until #5616, which is the opposite of the line below it — an
 * operator who trusted it ran with no STORAGE_PROVIDER expecting local disk
 * and got `S3_BUCKET environment variable is required` from a provider they
 * had not asked for. `'s3'` is the right default to keep, and it is what makes
 * the production guard underneath meaningful: warning when `local` is used in
 * production only reads as a warning if `s3` is the norm.
 *
 * This is the CONFIGURED provider. To read a stored object, ask the provider
 * that wrote it — {@link getProviderByName} with the row's `storageProvider`,
 * or {@link findObjectByKey} when nothing but the key was kept.
 *
 * PRODUCTION GUARD: Logs a warning if local provider is used in production.
 * All production deployments should use cloud storage ('s3').
 */
export function getStorageProvider(): StorageProvider {
    if (_provider) return _provider;

    const providerType = (env.STORAGE_PROVIDER || 's3') as StorageProviderType;

    // Production guard: warn (not fail) if local is used in production.
    // This allows migration windows while ensuring visibility.
    if (providerType === 'local' && env.NODE_ENV === 'production') {
        logger.warn(
            'Using local filesystem storage in production — set STORAGE_PROVIDER=s3',
            { component: 'storage', providerType },
        );
    }

    switch (providerType) {
        case 's3': {
            // Lazy import to avoid loading AWS SDK when not needed

            const { S3StorageProvider } = require('./s3-provider');
            _provider = new S3StorageProvider();
            break;
        }
        case 'local':
        default: {

            const { LocalStorageProvider } = require('./local-provider');
            _provider = new LocalStorageProvider();
            break;
        }
    }

    return _provider!;
}

/**
 * Forget every provider made so far (for testing).
 */
export function resetStorageProvider(): void {
    _provider = null;
    _providerCache.clear();
}

// ─── Provider Cache (by name) ───

const _providerCache = new Map<string, StorageProvider>();

/**
 * Get a provider instance by name, regardless of the configured default.
 * Used for dual-read during migration: reads from the backend that stored the file.
 *
 * @example
 *   const readProvider = getProviderByName(fileRecord.storageProvider);
 *   const stream = readProvider.readStream(fileRecord.pathKey);
 */
export function getProviderByName(name: StorageProviderType): StorageProvider {
    const cached = _providerCache.get(name);
    if (cached) return cached;

    let provider: StorageProvider;
    switch (name) {
        case 's3': {

            const { S3StorageProvider } = require('./s3-provider');
            provider = new S3StorageProvider();
            break;
        }
        case 'local':
        default: {

            const { LocalStorageProvider } = require('./local-provider');
            provider = new LocalStorageProvider();
            break;
        }
    }

    _providerCache.set(name, provider);
    return provider;
}

// ─── Path Generation ───

/** The last path segment, without the characters a file system or a header reads specially. */
function cleanFileName(name: string): string {
    // path.basename on Linux doesn't treat '\' as separator,
    // so explicitly strip directory components for both separators.
    const base = name.split(/[\\/]/).pop() || name;
    return base
        .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
        .replace(/\.{2,}/g, '.');
}

/**
 * Sanitize a filename: strip directory separators, control chars, limit length.
 */
export function sanitizeFileName(name: string): string {
    return cleanFileName(name).slice(0, 200);
}

/**
 * The most BYTES the name part of an object key takes. A file system allows 255
 * bytes for one name, and the local provider first writes
 * `<uuid>_<name>.tmp.<uuid>`, which leaves 177. A Cyrillic letter is two bytes,
 * so counting characters let a long Bulgarian name past what the disk takes.
 */
const OBJECT_NAME_MAX_BYTES = 150;

/**
 * The name part of an object key: the sanitised name, cut between code points to
 * fit, its extension kept. Only decoration, because the record keeps the whole
 * original name.
 */
function objectNamePart(name: string): string {
    const clean = cleanFileName(name);
    if (Buffer.byteLength(clean) <= OBJECT_NAME_MAX_BYTES) return clean;
    const extension = /\.[A-Za-z0-9]{1,16}$/.exec(clean)?.[0] ?? '';
    const stem = clean.slice(0, clean.length - extension.length);
    let room = OBJECT_NAME_MAX_BYTES - Buffer.byteLength(extension);
    let kept = '';
    for (const character of stem) {
        room -= Buffer.byteLength(character);
        if (room < 0) break;
        kept += character;
    }
    return kept + extension;
}

// ─── Storage Domains ───

/** Well-known storage domains for organizing tenant objects */
export type StorageDomain = 'evidence' | 'reports' | 'exports' | 'temp' | 'general';

const VALID_DOMAINS: readonly StorageDomain[] = ['evidence', 'reports', 'exports', 'temp', 'general'] as const;

// ─── Tenant Object Key Builder ───

export interface BuildKeyOptions {
    /** Storage domain (default: 'general') */
    domain?: StorageDomain;
    /** Override date for the yyyy/mm partition (default: now) */
    date?: Date;
}

/**
 * Build a tenant-scoped object key with domain partitioning.
 *
 * Format: `tenants/<tenantId>/<domain>/<yyyy>/<mm>/<uuid>_<sanitizedName>`
 *
 * Rules:
 * - tenantId is mandatory and validated
 * - original filename is sanitized (no traversal, no special chars)
 * - UUID prefix ensures uniqueness
 * - domain groups related objects (evidence, reports, exports, temp)
 *
 * @example
 *   buildTenantObjectKey('cuid123', 'evidence', 'audit-report.pdf')
 *   // → 'tenants/cuid123/evidence/2026/03/a1b2c3d4-..._audit-report.pdf'
 */
export function buildTenantObjectKey(
    tenantId: string,
    domain: StorageDomain,
    originalName: string,
    opts?: Omit<BuildKeyOptions, 'domain'>,
): string {
    if (!tenantId || typeof tenantId !== 'string') {
        throw badRequest('tenantId is required for object key generation');
    }
    if (!VALID_DOMAINS.includes(domain)) {
        throw badRequest(`Invalid storage domain: ${domain}. Must be one of: ${VALID_DOMAINS.join(', ')}`);
    }
    if (!originalName || typeof originalName !== 'string') {
        throw badRequest('originalName is required for object key generation');
    }

    return `tenants/${tenantId}/${domain}/${datedObjectName(originalName, opts?.date)}`;
}

/** `<yyyy>/<mm>/<uuid>_<sanitizedName>` — the part every key shares. */
function datedObjectName(originalName: string, date?: Date): string {
    const now = date ?? new Date();
    const yyyy = now.getFullYear().toString();
    const mm = (now.getMonth() + 1).toString().padStart(2, '0');
    return `${yyyy}/${mm}/${crypto.randomUUID()}_${objectNamePart(originalName)}`;
}

/**
 * Key for a file the law requires the books to keep after the workspace is
 * gone: `statutory/<tenantId>/<yyyy>/<mm>/<uuid>_<sanitizedName>`.
 *
 * Outside `tenants/<tenantId>/` on purpose. The tenant purge deletes everything
 * under that prefix, and `deletePrefix` accepts no other, so an object written
 * here outlives the purge. Only for the original of a record in
 * `TENANT_PURGE_RETAINED`, and that record has to carry the key itself: the
 * `FileRecord` that names the object is purged.
 * `tests/guards/statutory-object-key-writers.test.ts` lists who may call it.
 */
export function buildStatutoryObjectKey(tenantId: string, originalName: string, opts?: { date?: Date }): string {
    if (!/^[A-Za-z0-9_-]+$/.test(tenantId)) throw badRequest('tenantId is required for object key generation');
    if (!originalName) throw badRequest('originalName is required for object key generation');
    return `statutory/${tenantId}/${datedObjectName(originalName, opts?.date)}`;
}

/**
 * The prefix every object of one tenant is stored under, for
 * `StorageProvider.deletePrefix`. Refuses an id that is not one plain path
 * segment: the prefix decides what a purge deletes.
 */
export function tenantObjectPrefix(tenantId: string): string {
    const prefix = `tenants/${tenantId}/`;
    if (!isTenantPrefix(prefix)) {
        throw badRequest('tenantId is not usable as a storage prefix');
    }
    return prefix;
}

/**
 * The providers that may hold a tenant's objects: the configured one, and the
 * others this deployment can reach, because moving from one provider to
 * another leaves the old objects where they were written.
 */
export function storageProvidersInReach(): StorageProviderType[] {
    return [...new Set<StorageProviderType>([
        (env.STORAGE_PROVIDER || 's3') as StorageProviderType,
        'local',
        ...(env.S3_BUCKET ? (['s3'] as const) : []),
    ])];
}

/**
 * Generate a tenant-partitioned pathKey (backward-compatible).
 * Uses domain 'general'. For new code, prefer buildTenantObjectKey with explicit domain.
 */
export function generatePathKey(tenantId: string, originalName: string): string {
    return buildTenantObjectKey(tenantId, 'general', originalName);
}

// ─── Key Validation & Parsing ───

const TENANT_KEY_REGEX = /^tenants\/([^/]+)\/(evidence|reports|exports|temp|general)\/\d{4}\/\d{2}\/[a-f0-9-]+_.+$/;

/**
 * Runtime guard: asserts a key belongs to the expected tenant, under its own
 * prefix or its statutory one (identical bytes attached elsewhere reuse the
 * stored file, so any reader may meet a statutory key).
 * Use this before any storage operation to prevent cross-tenant access.
 *
 * @throws Error if key doesn't match expected tenant prefix
 */
export function assertTenantKey(pathKey: string, expectedTenantId: string): void {
    const own = pathKey.startsWith(`tenants/${expectedTenantId}/`) || pathKey.startsWith(`statutory/${expectedTenantId}/`);
    // The disk resolves `..`, so a key with one can carry the prefix and leave it.
    if (!own || pathKey.split('/').includes('..')) {
        throw tenantIsolationViolation(`Tenant isolation violation: key "${pathKey}" does not belong to tenant "${expectedTenantId}"`);
    }
}

// ─── Objects known only by their key ───

/** Whose object a bare key may name: a workspace, or the person whose photo it is. */
export type ObjectKeyOwner = { tenantId: string } | { avatarOf: string };

function assertKeyOwner(pathKey: string, owner: ObjectKeyOwner): void {
    if ('tenantId' in owner) return assertTenantKey(pathKey, owner.tenantId);
    if (!/^[A-Za-z0-9_-]+$/.test(owner.avatarOf) || pathKey !== `avatars/${owner.avatarOf}.webp`) {
        throw tenantIsolationViolation('Tenant isolation violation: the key is not a photo of this person');
    }
}

/** A store's own answer that it holds no such object. */
function isMissing(err: unknown): boolean {
    const { code, name, $metadata } = err as { code?: string; name?: string; $metadata?: { httpStatusCode?: number } };
    return code === 'ENOENT' || name === 'NotFound' || name === 'NoSuchKey' || $metadata?.httpStatusCode === 404;
}

export interface ObjectByKey extends HeadResult {
    /** Read it, from the store that holds it. */
    open(range?: ReadRange): Readable;
}

/**
 * An object of which only the key was kept (a photo, a pack's generated export,
 * a risk report): the configured store is asked first, then any other in
 * reach, so one written before the store changed is still found. `null` when
 * every store says it holds none; a store that could not answer is an error,
 * never "none".
 */
export async function findObjectByKey(pathKey: string, owner: ObjectKeyOwner): Promise<ObjectByKey | null> {
    assertKeyOwner(pathKey, owner);
    let unanswered: unknown;
    for (const name of storageProvidersInReach()) {
        try {
            const provider = getProviderByName(name);
            const head = await provider.head(pathKey);
            return { ...head, open: (range) => provider.readStream(pathKey, range) };
        } catch (err) {
            if (!isMissing(err)) unanswered ??= err;
        }
    }
    if (unanswered) throw unanswered;
    return null;
}

async function deleteFrom(stores: readonly StorageProviderType[], pathKey: string): Promise<void> {
    const settled = await Promise.allSettled(stores.map(async (name) => getProviderByName(name).delete(pathKey)));
    const failed = settled.find((r) => r.status === 'rejected');
    if (failed) throw failed.reason;
}

/** Delete such an object from every store in reach, or the next read would find the older copy. */
export async function deleteObjectByKey(pathKey: string, owner: ObjectKeyOwner): Promise<void> {
    assertKeyOwner(pathKey, owner);
    await deleteFrom(storageProvidersInReach(), pathKey);
}

/**
 * Write such an object anew, over the same key, and take any older copy out of
 * the other stores in reach, for the same reason.
 */
export async function replaceObjectByKey(pathKey: string, owner: ObjectKeyOwner, body: Buffer, opts?: WriteOptions): Promise<void> {
    assertKeyOwner(pathKey, owner);
    const store = getStorageProvider();
    await store.write(pathKey, body, opts);
    await deleteFrom(storageProvidersInReach().filter((name) => name !== store.name), pathKey);
}

/**
 * Delete a stored file's bytes: from the store its record names, and from every
 * other in reach. While files are moved between stores
 * (`scripts/files-to-bucket.ts`) one has a copy in each, and a deleted file must
 * not leave the other behind. Throws when a store could not do it.
 */
export async function deleteStoredObject(pathKey: string, recordedStore: StorageProviderType): Promise<void> {
    await deleteFrom([...new Set([recordedStore, ...storageProvidersInReach()])], pathKey);
}

/**
 * Parse a tenant ID from an object key.
 * Returns null if the key doesn't match the expected format.
 */
export function parseTenantKey(pathKey: string): { tenantId: string; domain: StorageDomain } | null {
    const match = pathKey.match(TENANT_KEY_REGEX);
    if (!match) return null;
    return { tenantId: match[1], domain: match[2] as StorageDomain };
}

// ─── Validation ───

/**
 * What `FILE_MAX_SIZE_BYTES` is when unset: 50 MB. It caps an evidence ZIP's
 * entries, a SharePoint import and a file an agent's code wrote, never a file
 * uploaded from a page.
 */
export const FILE_MAX_SIZE_DEFAULT_BYTES = 50 * 1024 * 1024;

const FILE_MAX_SIZE_BYTES = env.FILE_MAX_SIZE_BYTES || FILE_MAX_SIZE_DEFAULT_BYTES;

const FILE_ALLOWED_MIME = (env.FILE_ALLOWED_MIME || [
    'application/pdf',
    'image/jpeg',
    'image/png',
    'image/gif',
    'image/webp',
    'text/csv',
    'text/plain',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-excel',
    'application/json',
    'application/zip',
].join(','))
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);

export { FILE_MAX_SIZE_BYTES, FILE_ALLOWED_MIME };

export function isAllowedMime(mimeType: string): boolean {
    return FILE_ALLOWED_MIME.includes(mimeType);
}

export function isAllowedSize(sizeBytes: number): boolean {
    return sizeBytes > 0 && sizeBytes <= FILE_MAX_SIZE_BYTES;
}

/**
 * Validates a file's size and mime type (legacy API).
 */
export function validateFile(file: File, options?: { maxSizeMB?: number; allowedMimeTypes?: string[] }) {
    const maxSize = (options?.maxSizeMB || 10) * 1024 * 1024;
    const allowedTypes = options?.allowedMimeTypes || FILE_ALLOWED_MIME;

    if (file.size > maxSize) {
        throw badRequest(`File size validation failed: max size is ${options?.maxSizeMB || 10}MB`);
    }

    if (!allowedTypes.includes(file.type)) {
        throw badRequest(`File type validation failed: ${file.type} is not allowed`);
    }

    return true;
}
