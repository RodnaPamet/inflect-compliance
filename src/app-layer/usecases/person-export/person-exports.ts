/**
 * A one-person export's life (F4 step 7; owner decisions of 2027-01-01).
 *
 *   prepare   a handler holding `admin.compliance_dsar_manage` reads every
 *             part (Platform and each module) for an EXPORT request that is
 *             verified or in progress, builds the file and stores it. The row
 *             keeps counts, never values. Zero rows found is "not found".
 *   release   a second person who holds the same key and the key of every
 *             sealed part that holds rows (pay, sickness, an individual's
 *             trade) releases it and receives a one-time link valid seven
 *             days. The handler may release their own only where an owner has
 *             switched on the workspace's setting; the row then says so for
 *             good (`releasedAlone`, which the database admits only while the
 *             setting allows it). Nobody prepares or releases one about
 *             themselves.
 *   deliver   once: by the link (`openPersonExportLink`, no session) or by
 *             the releaser's own download. The file is deleted as it is
 *             handed over; the row and its checksum stay.
 *   expire    the daily job ends a released export whose link lapsed and a
 *             prepared one nobody released within seven days, and deletes
 *             their files (`expirePersonExports`).
 *
 * Every step is a person's, never a key's or an agent's, and is audited with
 * ids and counts only.
 *
 * @module app-layer/usecases/person-export/person-exports
 */
import { createHash, randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { prisma } from '@/lib/prisma';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { appendAuditEntry } from '@/lib/audit/audit-writer';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { buildTenantObjectKey, getProviderByName, getStorageProvider, type StorageProviderType } from '@/lib/storage';
import { MAX_IN_MEMORY_BYTES } from '@/lib/storage/in-memory-limit';
import { getBlockedReason, isDownloadAllowed } from '@/lib/storage/av-scan';
import { assertActingAsPerson } from '@/app-layer/policies/person-only.policies';
import { claimUnheldFiles, releaseClaimedFiles, type FileClaim } from '@/app-layer/services/stored-file-release';
import { runWithWrittenFile } from '@/app-layer/services/written-file';
import { buildPersonExportFile, type ExportSummary } from '@/lib/dsar-person-export/export-file';
import { readPlatformPersonSection } from './platform-section';
import { readModulePersonSections } from './module-sections';

export const DSAR_EXPORT_AUDIT_ACTIONS = {
    PREPARED: 'DSAR_EXPORT_PREPARED',
    RELEASED: 'DSAR_EXPORT_RELEASED',
    DISCARDED: 'DSAR_EXPORT_DISCARDED',
    DELIVERED: 'DSAR_EXPORT_DELIVERED',
    EXPIRED: 'DSAR_EXPORT_EXPIRED',
    SETTING_CHANGED: 'DSAR_EXPORT_SETTING_CHANGED',
} as const;

/** How long a released link, and an unreleased export, lasts. */
export const DSAR_EXPORT_LINK_DAYS = 7;
const DAY_MS = 86_400_000;

/** `dsx_` and 32 random bytes as base64url. */
export const DSAR_EXPORT_TOKEN = /^dsx_[A-Za-z0-9_-]{43}$/;
const TOKEN_PREFIX = 'dsx_';

const sha256Hex = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex');

/** The keys of a reader, by dotted name, as a role or the person's restricted access grants them. */
function holdsKey(ctx: RequestContext, dotted: string): boolean {
    const [domain, key] = dotted.split('.');
    const keys: unknown = (ctx.appPermissions as Readonly<Record<string, unknown>> | undefined)?.[domain];
    return typeof keys === 'object' && keys !== null && (keys as Readonly<Record<string, unknown>>)[key] === true;
}

function assertHandler(ctx: RequestContext): void {
    assertActingAsPerson(ctx, 'Exporting what is held about a person');
    if (!ctx.appPermissions?.admin?.compliance_dsar_manage) {
        throw forbidden('Not permitted to manage the data-subject-request register.');
    }
}

export interface PersonExportView {
    id: string;
    requestId: string;
    status: string;
    preparedByUserId: string;
    preparedAt: Date;
    releasedByUserId: string | null;
    releasedAt: Date | null;
    releasedAlone: boolean;
    linkExpiresAt: Date | null;
    deliveredAt: Date | null;
    deliveredBy: string | null;
    sha256: string;
    sizeBytes: number;
    sealedBy: string[];
    summary: ExportSummary;
}

const exportSelect = {
    id: true,
    requestId: true,
    status: true,
    preparedByUserId: true,
    preparedAt: true,
    releasedByUserId: true,
    releasedAt: true,
    releasedAlone: true,
    linkExpiresAt: true,
    deliveredAt: true,
    deliveredBy: true,
    sha256: true,
    sizeBytes: true,
    sealedBy: true,
    summaryJson: true,
} satisfies Prisma.DsarPersonExportSelect;

type ExportRow = Prisma.DsarPersonExportGetPayload<{ select: typeof exportSelect }>;

/** The summary this code wrote on the row. */
function summaryOf(json: Prisma.JsonValue): ExportSummary {
    return json as unknown as ExportSummary;
}

/** An export as the register shows it: counts only, never a value. */
function viewOf(row: ExportRow): PersonExportView {
    const { summaryJson, ...rest } = row;
    return { ...rest, summary: summaryOf(summaryJson) };
}

/** The request this workspace recorded, or one about its own member, with its subject. */
async function requestOf(db: PrismaTx, ctx: RequestContext, requestId: string) {
    const request = await db.dataSubjectRequest.findFirst({
        where: {
            id: requestId,
            OR: [
                { recordedInTenantId: ctx.tenantId },
                { user: { tenantMemberships: { some: { tenantId: ctx.tenantId, status: 'ACTIVE', acceptedAt: { not: null } } } } },
            ],
        },
        select: { id: true, type: true, status: true, subjectKind: true, userId: true, employeeId: true, crmPersonId: true },
    });
    if (!request) throw notFound('Data-subject request not found.');
    return request;
}

/** Whether the export is about the caller: their account, or an employment that is theirs. */
function isAboutCaller(ctx: RequestContext, request: { userId: string | null }, summaryAccounts: readonly string[]): boolean {
    return request.userId === ctx.userId || summaryAccounts.includes(ctx.userId);
}

function refuseAboutSelf(): never {
    throw forbidden('Nobody prepares or releases an export about themselves.', { reason: 'DSAR_EXPORT_ABOUT_SELF' });
}

// ─── Prepare ────────────────────────────────────────────────────────────────

export async function preparePersonExport(ctx: RequestContext, requestId: string): Promise<PersonExportView> {
    assertHandler(ctx);
    const request = await runInTenantContext(ctx, async (db) => {
        const r = await requestOf(db, ctx, requestId);
        if (r.type !== 'EXPORT') throw badRequest('Only an access request is answered with an export.', { reason: 'DSAR_EXPORT_NOT_AN_ACCESS_REQUEST' });
        if (r.status !== 'VERIFIED' && r.status !== 'IN_PROGRESS') {
            throw new ConflictError('Verify the request before preparing its export.', { reason: 'DSAR_EXPORT_REQUEST_NOT_VERIFIED', status: r.status });
        }
        return r;
    });
    if (request.userId === ctx.userId) refuseAboutSelf();

    const platform = await readPlatformPersonSection(ctx, requestId);
    const modules = await readModulePersonSections(ctx, requestId);
    const employmentAccounts = (modules.ERP?.tables ?? [])
        .filter((t) => t.model === 'ErpEmployment')
        .flatMap((t) => t.rows.map((r) => r.accountUserId))
        .filter((id): id is string => typeof id === 'string');
    if (isAboutCaller(ctx, request, employmentAccounts)) refuseAboutSelf();
    const subjectAccounts = [...new Set([...(request.userId ? [request.userId] : []), ...employmentAccounts])];

    const preparedAt = new Date();
    const built = await buildPersonExportFile(
        { tenantId: ctx.tenantId, requestId, subjectKind: request.subjectKind, preparedAt },
        { PLATFORM: platform, ...modules },
        subjectAccounts,
    );
    if (built.summary.totalRows === 0) throw notFound('Nothing in this workspace names this person.', { reason: 'DSAR_EXPORT_NOTHING_FOUND' });
    if (built.bytes.length > MAX_IN_MEMORY_BYTES) {
        throw badRequest('This export is larger than one file can hold.', { reason: 'DSAR_EXPORT_TOO_LARGE' });
    }

    const storage = getStorageProvider();
    const fileName = `person-export-${requestId}.zip`;
    const pathKey = buildTenantObjectKey(ctx.tenantId, 'exports', fileName);
    const written = await storage.write(pathKey, Readable.from(built.bytes), { mimeType: 'application/zip' });
    if (written.sha256 !== built.sha256 || written.sizeBytes !== built.bytes.length) {
        throw new ConflictError('The export was not stored intact.', { reason: 'DSAR_EXPORT_ALTERED' });
    }

    const row = await runWithWrittenFile(ctx, { storage, pathKey }, async (db) => {
        const open = await db.dsarPersonExport.count({
            where: { tenantId: ctx.tenantId, requestId, status: { in: ['PREPARED', 'RELEASED'] } },
        });
        if (open > 0) throw new ConflictError('This request already has an export waiting.', { reason: 'DSAR_EXPORT_ALREADY_OPEN' });
        const file = await db.fileRecord.create({
            data: {
                tenantId: ctx.tenantId,
                pathKey,
                originalName: fileName,
                mimeType: 'application/zip',
                sizeBytes: built.bytes.length,
                sha256: built.sha256,
                status: 'STORED',
                uploadedByUserId: ctx.userId,
                storedAt: new Date(),
                storageProvider: storage.name,
                domain: 'exports',
                scanStatus: 'SKIPPED',
            },
            select: { id: true },
        });
        const created = await db.dsarPersonExport.create({
            data: {
                tenantId: ctx.tenantId,
                requestId,
                preparedByUserId: ctx.userId,
                preparedAt,
                summaryJson: JSON.parse(JSON.stringify(built.summary)) as Prisma.InputJsonValue,
                sealedBy: built.sealedBy,
                fileRecordId: file.id,
                sha256: built.sha256,
                sizeBytes: built.bytes.length,
            },
            select: exportSelect,
        });
        await logEvent(db, ctx, {
            action: DSAR_EXPORT_AUDIT_ACTIONS.PREPARED,
            entityType: 'DsarPersonExport',
            entityId: created.id,
            detailsJson: {
                category: 'access',
                requestId,
                subjectKind: request.subjectKind,
                totalRows: built.summary.totalRows,
                truncated: built.summary.truncated,
                sealedBy: built.sealedBy,
                sha256: built.sha256,
            },
        });
        return created;
    });
    return viewOf(row);
}

// ─── Read ───────────────────────────────────────────────────────────────────

export async function listPersonExports(ctx: RequestContext, requestId: string): Promise<PersonExportView[]> {
    assertActingAsPerson(ctx, 'Reading a person export');
    if (!ctx.appPermissions?.admin?.compliance_dsar_view) {
        throw forbidden('Not permitted to read the data-subject-request register.');
    }
    return runInTenantContext(ctx, async (db) => {
        await requestOf(db, ctx, requestId);
        const rows = await db.dsarPersonExport.findMany({
            where: { tenantId: ctx.tenantId, requestId },
            orderBy: [{ preparedAt: 'desc' }, { id: 'desc' }],
            select: exportSelect,
            take: 50,
        });
        return rows.map((r) => viewOf(r));
    });
}

// ─── Release ────────────────────────────────────────────────────────────────

export interface ReleasedExport {
    export: PersonExportView;
    /** Shown once: only its hash is kept. */
    token: string;
}

export async function releasePersonExport(ctx: RequestContext, exportId: string): Promise<ReleasedExport> {
    assertHandler(ctx);
    const token = `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
    const now = new Date();
    const row = await runInTenantContext(ctx, async (db) => {
        const current = await db.dsarPersonExport.findFirst({
            where: { id: exportId, tenantId: ctx.tenantId },
            select: { ...exportSelect, request: { select: { userId: true } } },
        });
        if (!current) throw notFound('Export not found.');
        if (current.status !== 'PREPARED') {
            throw new ConflictError('Only a prepared export is released.', { reason: 'DSAR_EXPORT_NOT_PREPARED', status: current.status });
        }
        const summary = summaryOf(current.summaryJson);
        if (isAboutCaller(ctx, current.request, summary.subjectAccounts ?? [])) refuseAboutSelf();
        const missing = current.sealedBy.filter((k) => !holdsKey(ctx, k));
        if (missing.length > 0) {
            throw forbidden('Releasing this export needs the keys of every sealed part it holds.', {
                reason: 'DSAR_EXPORT_RELEASER_LACKS_KEYS',
                keys: missing,
            });
        }
        const alone = current.preparedByUserId === ctx.userId;
        if (alone) {
            const setting = await db.dsarExportSetting.findUnique({ where: { tenantId: ctx.tenantId }, select: { onePersonMayRelease: true } });
            if (!setting?.onePersonMayRelease) {
                throw forbidden('A second person releases this export.', { reason: 'DSAR_EXPORT_NEEDS_A_SECOND_PERSON' });
            }
        }
        const moved = await db.dsarPersonExport.updateMany({
            where: { id: exportId, tenantId: ctx.tenantId, status: 'PREPARED' },
            data: {
                status: 'RELEASED',
                releasedByUserId: ctx.userId,
                releasedAt: now,
                releasedAlone: alone,
                linkTokenHash: sha256Hex(token),
                linkExpiresAt: new Date(now.getTime() + DSAR_EXPORT_LINK_DAYS * DAY_MS),
            },
        });
        if (moved.count !== 1) throw new ConflictError('The export changed meanwhile; read it again.', { reason: 'DSAR_EXPORT_CHANGED_MEANWHILE' });
        await logEvent(db, ctx, {
            action: DSAR_EXPORT_AUDIT_ACTIONS.RELEASED,
            entityType: 'DsarPersonExport',
            entityId: exportId,
            detailsJson: { category: 'access', requestId: current.requestId, releasedAlone: alone, linkDays: DSAR_EXPORT_LINK_DAYS },
        });
        return db.dsarPersonExport.findFirstOrThrow({ where: { id: exportId, tenantId: ctx.tenantId }, select: exportSelect });
    });
    return { export: viewOf(row), token };
}

// ─── Discard, deliver, expire: each deletes the file ──────────────────────────

/** Take the file off the export in `db`, and claim its bytes for deletion after the commit. */
async function detachFile(db: PrismaTx, tenantId: string, exportId: string, fileRecordId: string | null): Promise<FileClaim | null> {
    if (!fileRecordId) return null;
    await db.dsarPersonExport.updateMany({ where: { id: exportId, tenantId }, data: { fileRecordId: null, fileDeletedAt: new Date() } });
    return claimUnheldFiles(db, { tenantId, fileRecordIds: [fileRecordId], removing: { DsarPersonExport: [exportId] } });
}

export async function discardPersonExport(ctx: RequestContext, exportId: string): Promise<PersonExportView> {
    assertHandler(ctx);
    const { row, claim } = await runInTenantContext(ctx, async (db) => {
        const moved = await db.dsarPersonExport.updateMany({
            where: { id: exportId, tenantId: ctx.tenantId, status: 'PREPARED' },
            data: { status: 'DISCARDED' },
        });
        if (moved.count !== 1) throw new ConflictError('Only a prepared export is discarded.', { reason: 'DSAR_EXPORT_NOT_PREPARED' });
        const current = await db.dsarPersonExport.findFirstOrThrow({ where: { id: exportId, tenantId: ctx.tenantId }, select: { fileRecordId: true, requestId: true } });
        const claim = await detachFile(db, ctx.tenantId, exportId, current.fileRecordId);
        await logEvent(db, ctx, {
            action: DSAR_EXPORT_AUDIT_ACTIONS.DISCARDED,
            entityType: 'DsarPersonExport',
            entityId: exportId,
            detailsJson: { category: 'access', requestId: current.requestId },
        });
        return { row: await db.dsarPersonExport.findFirstOrThrow({ where: { id: exportId, tenantId: ctx.tenantId }, select: exportSelect }), claim };
    });
    if (claim) await releaseClaimedFiles(claim);
    return viewOf(row);
}

export interface DeliveredFile {
    bytes: Buffer;
    fileName: string;
}

/** Read the stored bytes of a claimed delivery and check them against the row. */
async function readDelivered(file: { pathKey: string; storageProvider: string; sha256: string; scanStatus: string }, expected: string): Promise<Buffer> {
    if (!isDownloadAllowed(file.scanStatus)) throw forbidden(getBlockedReason());
    const provider = getProviderByName((file.storageProvider || 'local') as StorageProviderType);
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of provider.readStream(file.pathKey)) {
        const b = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
        size += b.length;
        if (size > MAX_IN_MEMORY_BYTES) throw new ConflictError('The stored export is not the one prepared.', { reason: 'DSAR_EXPORT_ALTERED' });
        chunks.push(b);
    }
    const bytes = Buffer.concat(chunks);
    if (sha256Hex(bytes) !== expected || file.sha256 !== expected) {
        throw new ConflictError('The stored export is not the one prepared.', { reason: 'DSAR_EXPORT_ALTERED' });
    }
    return bytes;
}

/**
 * The one delivery: claim it, read the bytes, then delete the file. Once the
 * claim commits the export is delivered whatever follows, so a second try,
 * by the link or the handler, finds nothing.
 */
async function deliver(
    db: PrismaTx,
    tenantId: string,
    exportId: string,
    by: 'LINK' | 'HANDLER',
    extra: Prisma.DsarPersonExportWhereInput,
): Promise<{ bytes: Buffer; claim: FileClaim | null; requestId: string } | null> {
    const now = new Date();
    const current = await db.dsarPersonExport.findFirst({
        where: { id: exportId, tenantId, status: 'RELEASED', linkExpiresAt: { gt: now }, ...extra },
        select: { requestId: true, sha256: true, fileRecordId: true, fileRecord: { select: { pathKey: true, storageProvider: true, sha256: true, scanStatus: true } } },
    });
    if (!current || !current.fileRecord || !current.fileRecordId) return null;
    const moved = await db.dsarPersonExport.updateMany({
        where: { id: exportId, tenantId, status: 'RELEASED' },
        data: { status: 'DELIVERED', deliveredAt: now, deliveredBy: by },
    });
    if (moved.count !== 1) return null;
    const bytes = await readDelivered(current.fileRecord, current.sha256);
    const claim = await detachFile(db, tenantId, exportId, current.fileRecordId);
    return { bytes, claim, requestId: current.requestId };
}

/** The releaser's single download, when the link cannot be used. */
export async function downloadPersonExport(ctx: RequestContext, exportId: string): Promise<DeliveredFile> {
    assertHandler(ctx);
    const result = await runInTenantContext(ctx, async (db) => {
        const delivered = await deliver(db, ctx.tenantId, exportId, 'HANDLER', { releasedByUserId: ctx.userId });
        if (!delivered) throw notFound('This export is not waiting to be downloaded by you.', { reason: 'DSAR_EXPORT_NOT_DOWNLOADABLE' });
        await logEvent(db, ctx, {
            action: DSAR_EXPORT_AUDIT_ACTIONS.DELIVERED,
            entityType: 'DsarPersonExport',
            entityId: exportId,
            detailsJson: { category: 'access', requestId: delivered.requestId, deliveredBy: 'HANDLER' },
        });
        return delivered;
    }, { timeout: 60_000 });
    if (result.claim) await releaseClaimedFiles(result.claim);
    return { bytes: result.bytes, fileName: `person-export-${result.requestId}.zip` };
}

function linkNotFound() {
    return notFound('This link does not open an export.', { reason: 'DSAR_EXPORT_LINK_NOT_FOUND' });
}

/**
 * Open a one-time link. The caller is nobody: the token's hash is the only
 * thing that names the export and its workspace. Every refusal is the same 404.
 */
export async function openPersonExportLink(token: string): Promise<DeliveredFile> {
    if (typeof token !== 'string' || !DSAR_EXPORT_TOKEN.test(token)) throw linkNotFound();
    const found = await prisma.dsarPersonExport.findUnique({
        where: { linkTokenHash: sha256Hex(token) },
        select: { id: true, tenantId: true, tenant: { select: { deletedAt: true } } },
    });
    if (!found || found.tenant.deletedAt) throw linkNotFound();
    const result = await prisma.$transaction(async (tx) => {
        const delivered = await deliver(tx, found.tenantId, found.id, 'LINK', {});
        if (!delivered) return null;
        await appendAuditEntry({
            tenantId: found.tenantId,
            userId: null,
            actorType: 'SYSTEM',
            entity: 'DsarPersonExport',
            entityId: found.id,
            action: DSAR_EXPORT_AUDIT_ACTIONS.DELIVERED,
            detailsJson: { category: 'access', requestId: delivered.requestId, deliveredBy: 'LINK' },
        });
        return delivered;
    }, { timeout: 60_000 });
    if (!result) throw linkNotFound();
    if (result.claim) await releaseClaimedFiles(result.claim);
    return { bytes: result.bytes, fileName: `person-export-${result.requestId}.zip` };
}

export interface ExpiryOutcome {
    expired: number;
    discarded: number;
}

/**
 * The daily job's step: a released export whose link lapsed is EXPIRED, a
 * prepared one nobody released within the same seven days is DISCARDED, and
 * their files are deleted. Bounded per run; the next day takes the rest.
 */
export async function expirePersonExports(now: Date = new Date(), limit = 200): Promise<ExpiryOutcome> {
    const staleBefore = new Date(now.getTime() - DSAR_EXPORT_LINK_DAYS * DAY_MS);
    const due = await prisma.dsarPersonExport.findMany({
        where: {
            OR: [
                { status: 'RELEASED', linkExpiresAt: { lte: now } },
                { status: 'PREPARED', preparedAt: { lte: staleBefore } },
            ],
        },
        orderBy: { id: 'asc' },
        select: { id: true, tenantId: true, status: true, requestId: true, fileRecordId: true },
        take: limit,
    });
    const outcome: ExpiryOutcome = { expired: 0, discarded: 0 };
    for (const row of due) {
        const to = row.status === 'RELEASED' ? 'EXPIRED' : 'DISCARDED';
        const claim = await prisma.$transaction(async (tx) => {
            const db: PrismaTx = tx;
            const moved = await db.dsarPersonExport.updateMany({ where: { id: row.id, tenantId: row.tenantId, status: row.status }, data: { status: to } });
            if (moved.count !== 1) return null;
            const claimed = await detachFile(db, row.tenantId, row.id, row.fileRecordId);
            await appendAuditEntry({
                tenantId: row.tenantId,
                userId: null,
                actorType: 'SYSTEM',
                entity: 'DsarPersonExport',
                entityId: row.id,
                action: to === 'EXPIRED' ? DSAR_EXPORT_AUDIT_ACTIONS.EXPIRED : DSAR_EXPORT_AUDIT_ACTIONS.DISCARDED,
                detailsJson: { category: 'data_lifecycle', requestId: row.requestId },
            });
            return claimed ?? ({ claimed: [], held: 0 } as FileClaim);
        });
        if (!claim) continue;
        await releaseClaimedFiles(claim);
        if (to === 'EXPIRED') outcome.expired += 1;
        else outcome.discarded += 1;
    }
    return outcome;
}

// ─── The setting ─────────────────────────────────────────────────────────────

export interface DsarExportSettingView {
    onePersonMayRelease: boolean;
    version: number;
}

export async function readDsarExportSetting(ctx: RequestContext): Promise<DsarExportSettingView> {
    if (!ctx.appPermissions?.admin?.compliance_dsar_view) throw forbidden('Not permitted to read the data-subject-request register.');
    return runInTenantContext(ctx, async (db) => {
        const row = await db.dsarExportSetting.findUnique({ where: { tenantId: ctx.tenantId }, select: { onePersonMayRelease: true, version: true } });
        return row ?? { onePersonMayRelease: false, version: 0 };
    });
}

/** An owner switches it, conditional on the version they read (0 before the first change). */
export async function setDsarExportSetting(ctx: RequestContext, input: { onePersonMayRelease: boolean; version: number }): Promise<DsarExportSettingView> {
    assertActingAsPerson(ctx, 'Changing who may release an export');
    if (!ctx.appPermissions?.admin?.owner_management) {
        throw forbidden('Only an owner decides whether one person may release an export.', { reason: 'DSAR_EXPORT_SETTING_IS_OWNER_TIER' });
    }
    return runInTenantContext(ctx, async (db) => {
        const current = await db.dsarExportSetting.findUnique({ where: { tenantId: ctx.tenantId }, select: { version: true, onePersonMayRelease: true } });
        if ((current?.version ?? 0) !== input.version) {
            throw new ConflictError('The setting changed meanwhile; read it again.', { reason: 'DSAR_EXPORT_SETTING_CHANGED_MEANWHILE' });
        }
        const next = current
            ? await db.dsarExportSetting.update({
                  where: { tenantId: ctx.tenantId },
                  data: { onePersonMayRelease: input.onePersonMayRelease, version: current.version + 1, changedByUserId: ctx.userId },
                  select: { onePersonMayRelease: true, version: true },
              })
            : await db.dsarExportSetting.create({
                  data: { tenantId: ctx.tenantId, onePersonMayRelease: input.onePersonMayRelease, changedByUserId: ctx.userId },
                  select: { onePersonMayRelease: true, version: true },
              });
        await logEvent(db, ctx, {
            action: DSAR_EXPORT_AUDIT_ACTIONS.SETTING_CHANGED,
            entityType: 'DsarExportSetting',
            entityId: ctx.tenantId,
            detailsJson: { category: 'access', onePersonMayRelease: next.onePersonMayRelease, version: next.version },
        });
        return next;
    });
}
