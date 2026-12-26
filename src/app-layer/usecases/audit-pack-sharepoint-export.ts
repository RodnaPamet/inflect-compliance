/**
 * SP-5 — export a frozen audit pack to SharePoint.
 *
 * Builds a ZIP ({README.md, pack.json manifest, items.csv, evidence/<files>})
 * and uploads it to a chosen SharePoint library folder so auditors can access
 * the pack in their native environment. Records the export on the AuditPack + an
 * IntegrationExecution row (for the sync-health dashboard).
 *
 * SP-F2: the ZIP now bundles the actual evidence FILE binaries under `evidence/`
 * (scanned-clean, non-deleted only; capped at SP_EXPORT_MAX_BYTES).
 *
 * @module usecases/audit-pack-sharepoint-export
 */
import JSZip from 'jszip';
import type { RequestContext } from '../types';
import { runInTenantContext } from '@/lib/db-context';
import { Prisma } from '@prisma/client';
import { badRequest, notFound } from '@/lib/errors/types';
import { assertCanAdmin } from '../policies/common';
import { assertCanViewPack } from '../policies/audit-readiness.policies';
import { assertCanDownloadEvidence } from '../policies/evidence.policies';
import { logEvent } from '../events/audit';
import { edgeLogger } from '@/lib/observability/edge-logger';
import { assertTenantKey, findObjectByKey, getProviderByName, sanitizeFileName, type StorageProviderType } from '@/lib/storage';
import { isDownloadAllowed } from '@/lib/storage/av-scan';
import { MAX_IN_MEMORY_BYTES } from '@/lib/storage/in-memory-limit';
import { getAuditPack, exportAuditPack } from './audit-readiness/packs';
import { agentCampaignFilesWithheldFrom } from '../services/agent-campaign-evidence-access';
import { streamToBuffer } from '../services/bundle-attachments';
import { recordFileDistributions } from '../services/file-distribution';
import {
    getSharePointClient,
    listSharePointConnections,
} from '../integrations/providers/sharepoint';

/** Total evidence-binary payload cap per export ZIP (manifest is always included). */
export const SP_EXPORT_MAX_BYTES = 200 * 1024 * 1024;

interface BundleFile {
    /** FileRecord id + content hash — carried so the ZIP's contents can be
     *  recorded in the distribution ledger and joined on later. `null` for a
     *  generated export, which has no FileRecord and is not a ledger entry. */
    id: string | null;
    sha256: string;
    pathKey: string;
    /** What the record holds; `null` for a generated export, which keeps only its key. */
    storageProvider: string | null;
    sizeBytes: number | null;
    name: string;
    scanStatus: string;
    status: string;
    deletedAt: Date | null;
}

/** Identity of one file that really went into the ZIP. */
export interface BundledFileIdentity { fileRecordId: string; sha256: string }

/**
 * Why a file did not make it into the pack, counted per reason.
 *
 * These were one undifferentiated `skipped` number, which is how an audit pack
 * handed to an external auditor could be silently missing evidence while the
 * UI said "success" and the IntegrationExecution row said PASSED. The reasons
 * are not interchangeable — "we refused to ship malware" and "your pack is
 * over 200MB" need different words to the person holding the pack.
 */
export interface SkippedBreakdown {
    /** Failed AV scan. Never bundled, in any scan mode. */
    infected: number;
    /** Scan still PENDING, or otherwise not yet cleared for download. */
    unscanned: number;
    /** Soft-deleted, or not in STORED state. */
    deleted: number;
    /** Would have pushed the ZIP past SP_EXPORT_MAX_BYTES. */
    sizeCapped: number;
    /** Larger than one file may be to go through memory (MAX_IN_MEMORY_BYTES). */
    tooLarge: number;
    /** Storage read threw — the file is referenced but unreadable. */
    unreadable: number;
    /**
     * The row's `pathKey` did not carry this tenant's canonical prefix.
     *
     * Not reachable through any known code path — both queries that produce
     * these rows filter `tenantId: ctx.tenantId`. It is the defence-in-depth
     * assertion's counter, kept separate from `unreadable` because the two
     * mean opposite things to an operator: unreadable is a storage problem,
     * this is a data-integrity one, and merging them is exactly the blur that
     * made a single `skipped` count useless.
     */
    foreignKey: number;
    /** An agent recertification's evidence, which this caller may not read. */
    restricted: number;
}

/** Total across every reason. */
export function totalSkipped(s: SkippedBreakdown): number {
    return s.infected + s.unscanned + s.deleted + s.sizeCapped + s.tooLarge + s.unreadable + s.foreignKey + s.restricted;
}

const NO_SKIPS: SkippedBreakdown = {
    infected: 0, unscanned: 0, deleted: 0, sizeCapped: 0, tooLarge: 0, unreadable: 0, foreignKey: 0, restricted: 0,
};

/**
 * `assertTenantKey` in predicate form.
 *
 * The shared helper throws `tenantIsolationViolation`, which is right for a
 * single-file read (`audit-hardening.ts`) — there is nothing to salvage. Here
 * one bad row must not abort an export of hundreds of good ones, so the throw
 * is caught and turned into a counted skip. Reusing the helper rather than
 * re-implementing the prefix check keeps the two definitions of "belongs to
 * this tenant" from drifting.
 */
function isTenantOwnedKey(pathKey: string, tenantId: string): boolean {
    try {
        assertTenantKey(pathKey, tenantId);
        return true;
    } catch {
        return false;
    }
}

/** One file's size and how to read it, before any byte of it is read. */
async function openBundleFile(f: BundleFile, tenantId: string) {
    if (f.storageProvider !== null && f.sizeBytes !== null) {
        const provider = getProviderByName(f.storageProvider as StorageProviderType);
        return { sizeBytes: f.sizeBytes, open: () => provider.readStream(f.pathKey) };
    }
    const found = await findObjectByKey(f.pathKey, { tenantId });
    if (!found) throw new Error('no store holds the generated export');
    return found;
}

/**
 * A pack's FILE item is a GENERATED EXPORT (#5121): `audit-hardening.ts`
 * writes the bytes to the object store and records the item with
 * `entityId = pathKey` and the file's name and hash in `snapshotJson`. No
 * FileRecord exists for it, so it was looked up as one, never found, and
 * silently left out of the ZIP. It is our own output — not an upload, never
 * AV-scanned — so it is bundled from its key, under the same tenant-prefix
 * check and byte cap as everything else.
 */
function generatedExportFile(item: { entityId: string; snapshotJson?: string | null }): BundleFile {
    let name = '';
    let sha256 = '';
    try {
        const snap = JSON.parse(item.snapshotJson ?? '{}') as { originalFilename?: unknown; sha256?: unknown };
        if (typeof snap.originalFilename === 'string') name = snap.originalFilename;
        if (typeof snap.sha256 === 'string') sha256 = snap.sha256;
    } catch {
        // An unreadable snapshot still names the object; the key's last
        // segment stands in for the name.
    }
    return {
        id: null,
        sha256,
        pathKey: item.entityId,
        storageProvider: null,
        sizeBytes: null,
        name: name || item.entityId.split('/').pop() || 'export',
        scanStatus: 'CLEAN',
        status: 'STORED',
        deletedAt: null,
    };
}

/**
 * Add the pack's evidence binaries and generated exports to the ZIP under
 * `evidence/`, skipping unscanned/deleted files and stopping at
 * SP_EXPORT_MAX_BYTES.
 */
async function bundleEvidenceBinaries(
    ctx: RequestContext,
    packItems: Array<{ entityType: string; entityId: string; snapshotJson?: string | null }>,
    zip: JSZip,
): Promise<{ bundled: number; skipped: SkippedBreakdown; bytes: number; identities: BundledFileIdentity[] }> {
    const evidenceIds = packItems.filter((i) => i.entityType === 'EVIDENCE').map((i) => i.entityId);
    const generatedExports = packItems.filter((i) => i.entityType === 'FILE').map(generatedExportFile);
    if (evidenceIds.length === 0 && generatedExports.length === 0) return { bundled: 0, skipped: { ...NO_SKIPS }, bytes: 0, identities: [] };

    const { files, withheld } = await runInTenantContext(ctx, async (db) => {
        const out: BundleFile[] = [];
        if (evidenceIds.length) {
            const ev = await db.evidence.findMany({
                where: { id: { in: evidenceIds }, tenantId: ctx.tenantId },
                select: { fileRecord: { select: { id: true, sha256: true, pathKey: true, storageProvider: true, sizeBytes: true, originalName: true, scanStatus: true, status: true, deletedAt: true } } },
            });
            for (const e of ev) {
                if (e.fileRecord) {
                    const fr = e.fileRecord;
                    out.push({ id: fr.id, sha256: fr.sha256, pathKey: fr.pathKey, storageProvider: fr.storageProvider, sizeBytes: fr.sizeBytes, name: fr.originalName, scanStatus: fr.scanStatus, status: fr.status, deletedAt: fr.deletedAt });
                }
            }
        }
        const ids = out.flatMap((f) => (f.id === null ? [] : [f.id]));
        return { files: out, withheld: await agentCampaignFilesWithheldFrom(db, ctx, ids) };
    });
    files.push(...generatedExports);

    let bundled = 0;
    const skipped: SkippedBreakdown = { ...NO_SKIPS };
    let bytes = 0;
    const usedNames = new Set<string>();
    // Identities of the files that REALLY made it into the ZIP — the ledger
    // must record what the auditor received, not what the pack listed.
    const identities: BundledFileIdentity[] = [];
    for (const f of files) {
        // Only bundle scanned-clean, stored, non-deleted files. Each rejection
        // is counted under its OWN reason — the caller has to be able to tell
        // the auditor which it was.
        if (f.status !== 'STORED' || f.deletedAt) { skipped.deleted++; continue; }
        if (f.id !== null && withheld.has(f.id)) { skipped.restricted++; continue; }
        if (!isDownloadAllowed(f.scanStatus)) {
            if (f.scanStatus === 'INFECTED') skipped.infected++;
            else skipped.unscanned++;
            continue;
        }
        // Defence-in-depth, matching `audit-hardening.ts`'s reference
        // implementation: the pathKey already came from a tenant-filtered
        // query, but re-assert the canonical `tenants/<tenantId>/` prefix
        // before touching storage so a corrupt or legacy row can never point
        // the reader at another tenant's object. The sibling had this and this
        // path did not — the inconsistency was the finding, not a live hole.
        if (!isTenantOwnedKey(f.pathKey, ctx.tenantId)) {
            skipped.foreignKey++;
            edgeLogger.warn('Audit-pack export: evidence pathKey failed the tenant-prefix check', {
                component: 'sharepoint',
            });
            continue;
        }
        try {
            const file = await openBundleFile(f, ctx.tenantId);
            if (file.sizeBytes > MAX_IN_MEMORY_BYTES) { skipped.tooLarge++; continue; }
            if (bytes + file.sizeBytes > SP_EXPORT_MAX_BYTES) { skipped.sizeCapped++; continue; }
            const buf = await streamToBuffer(file.open());
            let name = zipEntryName(f.name);
            if (usedNames.has(name)) name = `${bundled + 1}-${name}`; // de-dupe names within the ZIP
            usedNames.add(name);
            zip.file(`evidence/${name}`, buf);
            bundled++;
            bytes += file.sizeBytes;
            // The distribution ledger is keyed on FileRecords; a generated
            // export has none and is not an uploaded file that can later be
            // condemned, so it is bundled and not recorded there.
            if (f.id !== null) identities.push({ fileRecordId: f.id, sha256: f.sha256 });
        } catch (err) {
            skipped.unreadable++;
            edgeLogger.warn('Audit-pack export: evidence file read failed', {
                component: 'sharepoint',
                error: err instanceof Error ? err.message : String(err),
            });
        }
    }
    return { bundled, skipped, bytes, identities };
}

/**
 * The ZIP entry name for a bundled file (#5317). The stored name is the raw
 * upload filename, which an API caller controls: `../../.bashrc` or a name with
 * `/` in it would become a traversal or an unexpected folder in the archive
 * the customer extracts. Only a sanitised basename goes in, and a name that
 * sanitises to nothing usable is `file`.
 */
function zipEntryName(stored: string | null | undefined): string {
    const safe = sanitizeFileName(stored ?? '').trim();
    return safe === '' || /^\.+$/.test(safe) ? 'file' : safe;
}

export interface SpExportDestination {
    connectionId?: string;
    driveId: string;
    /** Target folder item id, or 'root'. */
    folderId?: string;
    /** e.g. '{auditName}-{date}' → '<name>-2026-06-09'. */
    namingTemplate?: string;
}

function renderName(template: string, packName: string, isoDate: string): string {
    const safeName = packName.replace(/[^\w.-]+/g, '-');
    return template.replace('{auditName}', safeName).replace('{date}', isoDate).replace('{isoDate}', isoDate);
}

export async function exportAuditPackToSharePoint(
    ctx: RequestContext,
    packId: string,
    dest: SpExportDestination,
    deps: { fetchImpl?: typeof fetch; now?: () => Date } = {},
): Promise<{
    spItemId: string;
    webUrl: string;
    bundled: number;
    skipped: SkippedBreakdown;
    skippedTotal: number;
    bytes: number;
}> {
    assertCanAdmin(ctx);
    assertCanViewPack(ctx);
    // The ZIP carries evidence files, so whoever sends it must be able to take them.
    assertCanDownloadEvidence(ctx);
    if (!dest.driveId) throw badRequest('driveId is required');

    const pack = await getAuditPack(ctx, packId);
    if (pack.status !== 'FROZEN') throw badRequest('Only FROZEN packs can be exported to SharePoint');

    // Build the ZIP from the pack manifest (json + csv).
    const json = await exportAuditPack(ctx, packId, 'json');
    const csv = (await exportAuditPack(ctx, packId, 'csv')) as { csv: string };
    const now = deps.now ? deps.now() : new Date();
    const isoDate = now.toISOString().slice(0, 10);
    const zip = new JSZip();
    zip.file(
        'README.md',
        `# ${pack.name}\n\nFrozen audit pack exported from Inflect.\n\n` +
            `- Status: ${pack.status}\n- Frozen: ${pack.frozenAt ?? 'n/a'}\n- Items: ${pack.items.length}\n- Exported: ${now.toISOString()}\n`,
    );
    zip.file('pack.json', JSON.stringify(json, null, 2));
    zip.file('items.csv', csv.csv);
    // SP-F2 — bundle the actual evidence binaries.
    const bundle = await bundleEvidenceBinaries(ctx, pack.items, zip);
    const skippedTotal = totalSkipped(bundle.skipped);
    const bytes = await zip.generateAsync({ type: 'uint8array' });

    const connectionId =
        dest.connectionId ?? (await listSharePointConnections(ctx))[0]?.id;
    if (!connectionId) throw notFound('No SharePoint connection configured');
    const client = await getSharePointClient(ctx, connectionId, deps);

    const fileName = `${renderName(dest.namingTemplate ?? '{auditName}-{isoDate}', pack.name, isoDate)}.zip`;
    const item = await client.uploadNewFile(
        dest.driveId,
        dest.folderId ?? 'root',
        fileName,
        bytes,
        'application/zip',
    );

    // ─── Distribution ledger ───
    //
    // Recorded AFTER `uploadNewFile` resolves, never before: until it does,
    // nothing has left. A ledger entry for an export that failed would claim
    // an exposure that never happened, and the report's whole value is that
    // its counts can be acted on.
    //
    // These copies are the unrevocable kind. The ZIP now lives in the
    // customer's SharePoint tenant; if one of these files is later condemned,
    // no expiry saves us — a human has to be told which pack, which drive, and
    // which file to go and delete. That is precisely what this records.
    await recordFileDistributions(
        bundle.identities.map((f) => ({
            tenantId: ctx.tenantId,
            fileRecordId: f.fileRecordId,
            sha256: f.sha256,
            channel: 'AUDIT_PACK_SHAREPOINT' as const,
            actorUserId: ctx.userId,
            destination: dest.driveId,
            contextType: 'AuditPack',
            contextId: packId,
        })),
    );

    await runInTenantContext(ctx, async (db) => {
        await db.auditPack.update({
            where: { id: packId },
            data: { spExportItemId: item.id, spExportWebUrl: item.webUrl ?? null, spExportedAt: now },
        });
        await db.integrationExecution.create({
            data: {
                tenantId: ctx.tenantId,
                connectionId,
                provider: 'sharepoint',
                automationKey: 'sharepoint.audit_pack_export',
                // PARTIAL when anything was left out. This was hardcoded
                // 'PASSED', so an export missing evidence recorded itself as a
                // clean run — the operator's only durable record of the
                // export said nothing was wrong.
                status: skippedTotal > 0 ? 'PARTIAL' : 'PASSED',
                triggeredBy: 'manual',
                resultJson: {
                    packId,
                    fileName,
                    spItemId: item.id,
                    evidenceBundled: bundle.bundled,
                    evidenceSkipped: skippedTotal,
                    // Per-reason, so the row says WHY, not just how many.
                    evidenceSkippedByReason: { ...bundle.skipped },
                    bytes: bundle.bytes,
                } as Prisma.InputJsonValue,
                completedAt: now,
            },
        });
        await logEvent(db, ctx, {
            action: 'AUDIT_PACK_EXPORTED_SHAREPOINT',
            entityType: 'AuditPack',
            entityId: packId,
            details: `Exported audit pack to SharePoint (${fileName})`,
            detailsJson: { category: 'data_lifecycle', summary: 'Audit pack exported to SharePoint' },
        });
    });

    // Return the counts, not just the link. The caller cannot warn about a
    // partial pack it was never told about — the UI read `webUrl` and fired an
    // unconditional success toast precisely because this was all it got.
    return {
        spItemId: item.id,
        webUrl: item.webUrl ?? '',
        bundled: bundle.bundled,
        skipped: bundle.skipped,
        skippedTotal,
        bytes: bundle.bytes,
    };
}
