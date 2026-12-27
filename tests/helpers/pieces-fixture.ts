/**
 * Two workspaces and the means to send files in pieces, for the suites that run
 * against both stores: the local disk and a bucket.
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';

import type { PrismaClient, Role } from '@prisma/client';

import type { RequestContext } from '@/app-layer/types';
import { STAFF_UPLOADS } from '@/app-layer/services/stored-upload-purposes';
import type { UploadDoor } from '@/app-layer/services/stored-upload-rules';
import { addressUploadParts, receiveUploadPart, startStoredUpload, type StoredUploadView } from '@/app-layer/usecases/stored-uploads';
import { hashForLookup } from '@/lib/security/encryption';
import { getStorageProvider, resetStorageProvider } from '@/lib/storage';
import { partBytes } from '@/lib/storage/part-size';
import type { StoredUploadPurpose } from '@/lib/upload/stored-upload';
import { deleteAuditRowsForTenants } from './audit-cleanup';
import { makeRequestContext } from './make-context';
import { startS3StandIn, type S3StandIn } from './s3-stand-in';

export const MIB = 1024 * 1024;

export interface TestStore {
    name: 'local' | 's3';
    bucket: S3StandIn | null;
    has(pathKey: string): Promise<boolean>;
    bytesOf(pathKey: string): Promise<Buffer>;
    /** Everything the store holds under a prefix, half-written files of a disk included. */
    keys(prefix: string): Promise<string[]>;
    /** Whether the store still holds the pieces of an unfinished object. */
    holdsPieces(ref: string): Promise<boolean>;
    close(): Promise<void>;
}

export async function openTestStore(name: 'local' | 's3', root: string): Promise<TestStore> {
    const bucket = name === 's3' ? await startS3StandIn('files') : null;
    Object.assign(process.env, { STORAGE_PROVIDER: name, FILE_STORAGE_ROOT: root });
    if (bucket) Object.assign(process.env, { S3_BUCKET: 'files', S3_ENDPOINT: bucket.url, S3_ACCESS_KEY_ID: 'id', S3_SECRET_ACCESS_KEY: 'secret' });
    resetStorageProvider();
    return {
        name,
        bucket,
        has: (key) => getStorageProvider().head(key).then(() => true, () => false),
        bytesOf: async (key) => {
            const chunks: Buffer[] = [];
            for await (const chunk of getStorageProvider().readStream(key)) chunks.push(chunk as Buffer);
            return Buffer.concat(chunks);
        },
        keys: async (prefix) => {
            const all = bucket ? [...bucket.objects.keys()] : (await fs.readdir(root, { recursive: true, withFileTypes: true }))
                .filter((entry) => entry.isFile()).map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)));
            return all.filter((key) => key.startsWith(prefix));
        },
        holdsPieces: async (ref) => bucket
            ? bucket.openUploads.has(ref)
            : (await fs.readdir(root, { recursive: true })).some((name) => name.endsWith(`.parts-${ref}`)),
        close: async () => {
            await bucket?.close();
            await fs.rm(root, { recursive: true, force: true });
        },
    };
}

/** Bytes no other file has. */
export function freshBytes(size: number): Buffer {
    const bytes = Buffer.alloc(size, crypto.randomUUID());
    crypto.randomFillSync(bytes, 0, Math.min(size, 64));
    return bytes;
}
export const sha256 = (bytes: Buffer) => crypto.createHash('sha256').update(bytes).digest('hex');

export function start(ctx: RequestContext, bytes: Buffer, over: { purpose?: StoredUploadPurpose; targetId?: string; details?: unknown; fileName?: string; mimeType?: string } = {}, door: UploadDoor = STAFF_UPLOADS): Promise<StoredUploadView> {
    return startStoredUpload(ctx, door, { purpose: 'EVIDENCE_FILE', fileName: 'report.pdf', mimeType: 'application/pdf', sizeBytes: bytes.length, ...over });
}

/** Send some parts the way a browser does: to the address given for each. */
export async function sendParts(ctx: RequestContext, upload: StoredUploadView, bytes: Buffer, numbers?: number[], door: UploadDoor = STAFF_UPLOADS): Promise<void> {
    const wanted = numbers ?? Array.from({ length: upload.partCount }, (_, i) => i + 1);
    for (const address of await addressUploadParts(ctx, door, upload.id, wanted)) {
        const from = (address.partNumber - 1) * upload.partSizeBytes;
        const body = bytes.subarray(from, from + partBytes(upload.sizeBytes, upload.partSizeBytes, address.partNumber));
        await sendTo(ctx, upload.id, address, body, door);
    }
}

export async function sendTo(ctx: RequestContext, uploadId: string, address: { url: string; partNumber: number }, body: Buffer, door: UploadDoor = STAFF_UPLOADS): Promise<void> {
    if (address.url.startsWith('/')) {
        await receiveUploadPart(ctx, door, uploadId, address.partNumber, Readable.from([body]));
        return;
    }
    const res = await fetch(address.url, { method: 'PUT', body: new Uint8Array(body) });
    if (!res.ok) throw new Error(`the store answered ${res.status}`);
}

export interface Workspace {
    id: string;
    member(name: string, role?: Role): Promise<RequestContext>;
}

/** A workspace whose members are real rows, because the finishing job reads them. */
export async function openWorkspace(prisma: PrismaClient, id: string): Promise<Workspace> {
    await prisma.tenant.create({ data: { id, name: id, slug: id } });
    return {
        id,
        member: async (name, role = 'EDITOR') => {
            const email = `${name}@${id}.test`;
            const { id: userId } = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name } });
            await prisma.tenantMembership.create({ data: { tenantId: id, userId, role } });
            return makeRequestContext(role, { tenantId: id, tenantSlug: id, userId });
        },
    };
}

const TABLES = [
    'StoredUpload', 'ArchiveImport', 'Nis2ExternalAssessmentArchive', 'Nis2ExternalAssessmentFile', 'Nis2ExternalAssessment', 'EvidenceReview', 'EvidenceControlLink', 'Evidence',
    'FileRecord', 'Control', 'TenantApiKey', 'TenantMembership', 'TenantCustomRole', 'TenantSecuritySettings',
];

export async function removeWorkspaces(prisma: PrismaClient, ids: string[]): Promise<void> {
    const userIds = (await prisma.tenantMembership.findMany({ where: { tenantId: { in: ids } }, select: { userId: true } })).map((m) => m.userId);
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe('SET LOCAL session_replication_role = replica');
        for (const table of TABLES) await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "tenantId" = ANY($1)`, ids);
    });
    await deleteAuditRowsForTenants(prisma, ids);
    await prisma.$executeRawUnsafe('DELETE FROM "Tenant" WHERE "id" = ANY($1)', ids);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
}
