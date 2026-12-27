import { PrismaTx } from '@/lib/db-context';
import { badRequest } from '@/lib/errors/types';
import { env } from '@/env';
import { RequestContext } from '../types';

export class FileRepository {
    static async createPending(
        db: PrismaTx,
        ctx: RequestContext,
        data: {
            pathKey: string;
            originalName: string;
            mimeType: string;
            sizeBytes: number;
            sha256: string;
            storageProvider?: string;
            bucket?: string | null;
            domain?: string;
        },
    ) {
        return db.fileRecord.create({
            data: {
                tenantId: ctx.tenantId,
                pathKey: data.pathKey,
                originalName: data.originalName,
                mimeType: data.mimeType,
                sizeBytes: data.sizeBytes,
                sha256: data.sha256,
                status: 'PENDING',
                uploadedByUserId: ctx.userId,
                storageProvider: data.storageProvider || env.STORAGE_PROVIDER,
                bucket: data.bucket || null,
                domain: data.domain || 'general',
            },
        });
    }

    static async markStored(db: PrismaTx, _ctx: RequestContext, id: string) {
        return db.fileRecord.update({
            where: { id },
            data: { status: 'STORED', storedAt: new Date() },
        });
    }

    static async markFailed(db: PrismaTx, _ctx: RequestContext, id: string) {
        return db.fileRecord.update({
            where: { id },
            data: { status: 'FAILED' },
        });
    }

    static async markDeleted(db: PrismaTx, _ctx: RequestContext, id: string) {
        return db.fileRecord.update({
            where: { id },
            data: { status: 'DELETED' },
        });
    }

    static async getById(db: PrismaTx, ctx: RequestContext, id: string) {
        return db.fileRecord.findFirst({
            where: { id, tenantId: ctx.tenantId },
        });
    }

    static async getByIdForTenant(db: PrismaTx, tenantId: string, id: string) {
        return db.fileRecord.findFirst({
            where: { id, tenantId },
        });
    }

    static async listByTenant(db: PrismaTx, ctx: RequestContext, options?: { status?: string }) {
        const where: Record<string, unknown> = { tenantId: ctx.tenantId };
        if (options?.status) where.status = options.status;
        return db.fileRecord.findMany({
            where,
            orderBy: { createdAt: 'desc' },
        });
    }

    /**
     * Find the FileRecord that already owns a SHA-256 hash for a tenant (dedup).
     *
     * Two dispositions claim a hash, and the lookup has to see BOTH:
     *
     *   STORED    the canonical copy. A later identical upload reuses this row
     *             instead of storing the same bytes twice.
     *   INFECTED  quarantined, while uploads were still checked for viruses.
     *             Such a row has `status: 'FAILED'`, so a STORED-only lookup
     *             would miss it and the identical bytes could be uploaded
     *             again. A condemned hash stays condemned; this query is where
     *             that is decided.
     *
     * Infected is matched FIRST, deliberately. The same bytes may have been
     * stored before the signature that catches them shipped, in which case both
     * rows exist — and then the verdict has to win rather than whichever row
     * `findFirst` happened to reach. Two narrow queries rather than one `OR`
     * because that ordering must not depend on the planner.
     */
    static async findBySha256(db: PrismaTx, tenantId: string, sha256: string) {
        const quarantined = await db.fileRecord.findFirst({
            where: { tenantId, sha256, scanStatus: 'INFECTED' },
        });
        if (quarantined) return quarantined;

        const stored = await db.fileRecord.findFirst({
            where: { tenantId, sha256, status: 'STORED' },
        });
        // The caller is about to attach it. One deleted since the read is not
        // reused, and the caller stores its own copy.
        return stored && (await FileRepository.holdForAttach(db, tenantId, [stored.id])) ? stored : null;
    }

    /**
     * Keep these files from being deleted until this transaction ends, so the
     * record about to point at them is written first. Call it in the
     * transaction that writes the record: a deletion locks the file before it
     * asks who holds it (`services/stored-file-release.ts`), so it waits, then
     * sees the new holder. A foreign key's own check takes the same lock; a
     * column with none, and any reuse of a stored record, needs this.
     *
     * @returns false when any of them is missing from the tenant or deleted.
     */
    static async holdForAttach(db: PrismaTx, tenantId: string, ids: readonly string[]): Promise<boolean> {
        const wanted = [...new Set(ids)];
        if (wanted.length === 0) return true;
        const held = await db.$queryRaw<Array<{ id: string }>>`
            SELECT "id" FROM "FileRecord"
             WHERE "tenantId" = ${tenantId} AND "id" = ANY(${wanted}::text[])
               AND "status" <> 'DELETED' AND "deletedAt" IS NULL
             ORDER BY "id" FOR KEY SHARE`;
        return held.length === wanted.length;
    }

    /**
     * Find old PENDING FileRecords for cleanup.
     */
    static async findPendingOlderThan(db: PrismaTx, tenantId: string, olderThan: Date) {
        return db.fileRecord.findMany({
            where: {
                tenantId,
                status: 'PENDING',
                createdAt: { lt: olderThan },
            },
        });
    }

    // ─── Virus-check verdict ───

    /**
     * Record a scan verdict.
     *
     * INFECTED IS TERMINAL ON THIS PATH. This used to be an unconditional
     * `update`, which made the repository a general-purpose setter that could
     * walk a row from INFECTED back to CLEAN. The download gates trust
     * `scanStatus` alone, so that transition is a served-malware bug.
     *
     * The write is a conditional `updateMany` claim: a read-then-write would
     * let two racing writers both pass a prior read of the current verdict.
     *
     * @returns the updated row, or `null` when the claim was refused — the
     *   row is already INFECTED, or no longer exists. A caller must never read
     *   `null` as success.
     *
     * Clearing a false-positive quarantine is deliberately not reachable from
     * here. See {@link clearInfectedVerdict}.
     */
    static async updateScanStatus(
        db: PrismaTx,
        id: string,
        scanStatus: 'PENDING' | 'CLEAN' | 'INFECTED' | 'SKIPPED',
        scanDetails?: string,
    ) {
        const claimed = await db.fileRecord.updateMany({
            where: { id, scanStatus: { not: 'INFECTED' } },
            data: {
                scanStatus,
                ...(scanDetails ? { scanDetails } : {}),
                updatedAt: new Date(),
            },
        });
        if (claimed.count === 0) return null;
        return db.fileRecord.findUnique({ where: { id } });
    }

    /** @returns `null` if the row is already INFECTED — see {@link updateScanStatus}. */
    static async markScanClean(db: PrismaTx, id: string) {
        return FileRepository.updateScanStatus(db, id, 'CLEAN');
    }

    static async markScanInfected(db: PrismaTx, id: string, details?: string) {
        return FileRepository.updateScanStatus(db, id, 'INFECTED', details);
    }

    /**
     * THE SANCTIONED ESCAPE HATCH from a terminal INFECTED verdict.
     *
     * This is the only way a quarantined FileRecord returns to service, and
     * it exists for exactly one consumer: an admin clearing a false positive.
     * It is deliberately not a general-purpose setter — the ordinary path,
     * {@link updateScanStatus}, cannot reach CLEAN from INFECTED at all, and
     * this one cannot reach anything except CLEAN, from INFECTED, once.
     *
     * CONTRACT FOR THE CALLING USECASE (authorization and the audit chain
     * live above this layer, so the repository cannot enforce them itself —
     * what it enforces is that you cannot call it without having done them):
     *
     *   1. AUTHORIZE FIRST. Gate the route with
     *      `requirePermission('admin.tenant_lifecycle', …)` from
     *      `@/lib/security/permission-middleware`. Returning suspected
     *      malware to circulation is an OWNER-grade decision, not an
     *      evidence-editor one — `admin.tenant_lifecycle` is the key ADMIN
     *      is explicitly denied and only OWNER carries.
     *   2. WRITE THE AUDIT ROW FIRST, through the canonical hash-chained
     *      writer — `appendAuditEntry({ action: 'FILE_QUARANTINE_CLEARED',
     *      entity: 'FileRecord', entityId: id, … })` from `@/lib/audit` —
     *      and pass the returned `id` as `auditLogId`. Use that writer, not
     *      `logEvent` from `@/app-layer/events/audit`: `logEvent` resolves
     *      to void, so it cannot hand you the id this signature demands.
     *      The ordering is deliberate: the audit entry records that the
     *      decision was TAKEN, so it must survive even when this write then
     *      refuses. Requiring the id in the signature is what makes
     *      "audited" a compile-time obligation rather than a convention the
     *      next caller forgets.
     *   3. CAPTURE A HUMAN `reason`. It is stamped into `scanDetails`, so the
     *      row carries the provenance of its own reversal — nobody reading
     *      the FileRecord later sees a bare CLEAN with no history.
     *
     * The transition is exact and atomic. The predicate names the source
     * state and the data block moves both columns together: there is no window
     * in which the row is readable as CLEAN-but-still-quarantined. A DELETED
     * row is excluded from the predicate so clearing a verdict can never
     * resurrect a deleted file.
     *
     * @returns the restored row, or `null` when there was nothing to clear —
     *   the row was not INFECTED, was DELETED, or belongs to another tenant.
     */
    static async clearInfectedVerdict(
        db: PrismaTx,
        id: string,
        override: {
            /** Tenant that owns the row. Defence in depth beside RLS. */
            tenantId: string;
            /** The admin who took the decision. */
            clearedByUserId: string;
            /** Human justification. Stamped into `scanDetails`. */
            reason: string;
            /** Id of the `AuditLog` row written BEFORE this call. */
            auditLogId: string;
        },
    ) {
        if (!override.reason.trim()) {
            throw badRequest('clearInfectedVerdict requires a reason for the reversal');
        }
        if (!override.auditLogId.trim()) {
            throw badRequest(
                'clearInfectedVerdict requires the id of the audit entry recording the decision',
            );
        }

        const cleared = await db.fileRecord.updateMany({
            where: {
                id,
                tenantId: override.tenantId,
                scanStatus: 'INFECTED',
                // Quarantine lifts in the same statement, and only from a
                // state that can hold a live file. DELETED stays DELETED.
                status: { in: ['FAILED', 'STORED'] },
            },
            data: {
                scanStatus: 'CLEAN',
                status: 'STORED',
                scanDetails: JSON.stringify({
                    result: 'false_positive_cleared',
                    reason: override.reason,
                    clearedByUserId: override.clearedByUserId,
                    auditLogId: override.auditLogId,
                    clearedAt: new Date().toISOString(),
                }),
                scannedAt: new Date(),
                updatedAt: new Date(),
            },
        });
        if (cleared.count === 0) return null;
        return db.fileRecord.findUnique({ where: { id } });
    }

    /**
     * The rows {@link clearInfectedVerdict} exists to act on.
     *
     * WHY A DEDICATED METHOD rather than a `scanStatus` option on
     * {@link listByTenant}: that one is unbounded and selects whole rows.
     * One bad signature update could condemn every matching upload in a
     * library at once, so this query must never be allowed to return "all of
     * them" — hence the mandatory `take` and the
     * explicit `select`, which keeps `pathKey` (a storage locator) out of a
     * response whose whole purpose is to be read by a human.
     *
     * DELETED ROWS ARE EXCLUDED, matching the write's predicate: a deleted
     * file cannot be returned to circulation, so listing it would offer an
     * action that is guaranteed to fail.
     *
     * Ordering is `scannedAt` DESC with `id` DESC as the tiebreak, because a
     * bulk re-scan stamps many rows within the same millisecond and a walk
     * over a non-unique sort key silently skips or repeats rows.
     *
     * `scannedAt` is nullable (a row can be INFECTED with no stamp if it was
     * condemned by a path that did not set one). Postgres orders NULLS FIRST
     * on DESC by default and Prisma emits a bare `ORDER BY "scannedAt" DESC`,
     * so unstamped rows lead the walk. Either end is fine; what matters is
     * that the keyset predicate below agrees with it, which is why it is
     * spelled out rather than assumed.
     *
     * PAGINATION IS A KEYSET WALK, NOT A PRISMA `cursor`. Prisma's `cursor`
     * requires the cursor ROW to still satisfy the `where` — and the whole
     * point of this list is to feed an action that removes a row from it.
     * Clear one file's quarantine, ask for the next page, and a
     * cursor-based walk returns EMPTY: the remaining quarantined files
     * become invisible, and on an incident surface an empty page reads as
     * "nothing is quarantined". A stale or garbage cursor did the same.
     * The keyset below is self-contained — it compares values, not row
     * identity, so it does not care whether the anchor row still exists.
     *
     * @param take hard bound on the page; the caller clamps it.
     * @param after opaque position from the previous page's last row.
     */
    static async listQuarantined(
        db: PrismaTx,
        tenantId: string,
        opts: { take: number; after?: { scannedAt: Date | null; id: string } },
    ) {
        const after = opts.after;
        // Keyset, matching `ORDER BY scannedAt DESC NULLS FIRST, id DESC`.
        // Anchored in the NULL block: the rest of that block by id, then
        // every stamped row. Anchored on a stamp: older stamps, then the
        // same stamp by id.
        const keyset = after
            ? {
                  OR:
                      after.scannedAt === null
                          ? [
                                { scannedAt: null, id: { lt: after.id } },
                                { scannedAt: { not: null } },
                            ]
                          : [
                                { scannedAt: { lt: after.scannedAt } },
                                { scannedAt: after.scannedAt, id: { lt: after.id } },
                            ],
              }
            : {};
        return db.fileRecord.findMany({
            where: {
                tenantId,
                scanStatus: 'INFECTED',
                status: { not: 'DELETED' },
                ...keyset,
            },
            select: {
                id: true,
                originalName: true,
                mimeType: true,
                sizeBytes: true,
                sha256: true,
                domain: true,
                status: true,
                scanStatus: true,
                scanDetails: true,
                scannedAt: true,
                createdAt: true,
                uploadedByUserId: true,
            },
            orderBy: [{ scannedAt: 'desc' }, { id: 'desc' }],
            take: opts.take,
        });
    }

    static async getByPathKey(db: PrismaTx, pathKey: string) {
        return db.fileRecord.findFirst({
            where: { pathKey },
        });
    }

    // R5-P1 #1 — `isFileOwnedByTenant` was removed. It treated a match on the
    // caller-writable `Evidence.content` as proof of file ownership, which let
    // an attacker "own" any tenant's pathKey by filing an evidence row pointing
    // at it. A file is served only through the record that holds it, resolved in
    // the caller's tenant, so the method is gone entirely.
}
