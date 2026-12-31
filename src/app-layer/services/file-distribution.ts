/**
 * File distribution ledger — who was given which file.
 *
 * One entry per file per egress, written AT THE MOMENT BYTES LEAVE: a download,
 * a signed URL, an audit pack pushed to SharePoint. Each carries the content
 * hash, because the same bytes can sit under several FileRecord rows
 * (re-upload, evidence versioning), so when a file turns out to be harmful the
 * trail says who holds a copy.
 *
 * WHY THE AUDIT TRAIL IS THE STORE, not a new table. A distribution record is
 * a claim about who received what — it is evidence, and its whole value is
 * that it cannot be edited after the fact. `AuditLog` is already exactly that
 * store: hash-chained, append-only at both the application layer and a DB
 * trigger, tenant-scoped under RLS, streamed to the tenant's SIEM, and already
 * classified in `docs/data-retention.md`. A fresh `FileDistribution` table
 * would have been a mutable, un-chained sibling that had to re-earn every one
 * of those properties. The lookup stays an indexed equality query
 * (`@@index([tenantId, action])`, plus `entityId` narrowing), not a JSON scan.
 *
 * WHAT THIS DOES NOT DO. It does not un-send anything. Recording is
 * deliberately FAIL-SAFE at every call site: a ledger write that throws logs
 * loudly and lets the download or export proceed, because refusing a legitimate
 * auditor's download to protect our own bookkeeping is the worse failure. So
 * the ledger is a lower bound on who received a file.
 *
 * @module app-layer/services/file-distribution
 */
import { appendAuditEntry } from '@/lib/audit/audit-writer';
import { logger } from '@/lib/observability/logger';

// ─── Actions ────────────────────────────────────────────────────────

/** Ledger entry: these bytes left the platform through `channel`. */
export const FILE_DISTRIBUTED_ACTION = 'FILE_DISTRIBUTED';

/** Marks a ledger entry's `detailsJson` so a reader can recognise one. */
export const FILE_DISTRIBUTION_KIND = 'file_distribution';

// ─── Channels ───────────────────────────────────────────────────────

/** Every way bytes currently leave the platform. */
export type DistributionChannel =
    | 'EVIDENCE_DOWNLOAD'
    // An inline preview or gallery thumbnail of evidence (#4277). Same route,
    // same gates and the same bytes as a download, so it is an egress all the
    // same; kept apart so the ledger can tell a view from a download.
    | 'EVIDENCE_PREVIEW'
    | 'TRUST_CENTER_DOWNLOAD'
    | 'AUDIT_PACK_SHAREPOINT'
    | 'PORTABILITY_BUNDLE';

/**
 * Channels whose copies cannot be taken back at all.
 *
 * A presigned URL is *bounded* — it stops working at a known instant (#2040
 * pinned the trust-center URL to the authenticated path's 300s), so the
 * exposure it represents has an end date we can state. A ZIP sitting in a
 * customer's SharePoint tenant has none: it is a permanent copy, and the only
 * honest remediation is telling a human which artefact to go and delete.
 * Keeping the two classes separate in the report is the point — collapsing
 * them into one "distributions" count is what makes such a count useless.
 */
export const UNREVOCABLE_CHANNELS: ReadonlySet<DistributionChannel> = new Set<DistributionChannel>([
    'AUDIT_PACK_SHAREPOINT',
    'PORTABILITY_BUNDLE',
]);

/** True when a copy through this channel is permanent. */
export function isUnrevocable(channel: string): boolean {
    return UNREVOCABLE_CHANNELS.has(channel as DistributionChannel);
}

// ─── Recording ──────────────────────────────────────────────────────

export interface RecordDistributionInput {
    tenantId: string;
    fileRecordId: string;
    /** Content hash — the join key across rows holding the same bytes. */
    sha256: string;
    channel: DistributionChannel;
    /** Who received it, as an opaque user id. NEVER an email — see Epic C.4. */
    actorUserId?: string | null;
    /**
     * Where the bytes went, in non-identifying terms: a SharePoint drive id, a
     * storage provider name. Anything that names a PERSON belongs in
     * `contextType`/`contextId` instead, so the identity is recoverable by
     * joining the referenced row rather than copied into the SIEM payload.
     */
    destination?: string | null;
    /** Owning artefact, e.g. `AuditPack` / `TrustCenterAccessRequest`. */
    contextType?: string | null;
    contextId?: string | null;
    /**
     * For a presigned URL: the instant it stops working. Omit when the bytes
     * were streamed or embedded — those are already fully delivered.
     */
    signedUrlExpiresAt?: Date | null;
}

/** The `detailsJson` payload of one ledger entry. */
export interface DistributionDetails {
    category: 'custom';
    kind: typeof FILE_DISTRIBUTION_KIND;
    channel: DistributionChannel;
    sha256: string;
    destination: string | null;
    contextType: string | null;
    contextId: string | null;
    signedUrlExpiresAt: string | null;
    revocable: boolean;
}

/**
 * Append one ledger entry. NEVER throws — a failure here must not fail the
 * download or export that is already in flight.
 *
 * @returns true when the entry landed, false when it was skipped or failed.
 */
export async function recordFileDistribution(input: RecordDistributionInput): Promise<boolean> {
    // A record without a tenant, a file or a hash cannot be joined on later,
    // so it is not a record.
    if (!input.tenantId || !input.fileRecordId || !input.sha256) {
        logger.warn('file-distribution: skipped an unjoinable ledger entry', {
            component: 'file-distribution',
            channel: input.channel,
            hasTenant: Boolean(input.tenantId),
            hasFileRecord: Boolean(input.fileRecordId),
            hasSha256: Boolean(input.sha256),
        });
        return false;
    }

    const details: DistributionDetails = {
        category: 'custom',
        kind: FILE_DISTRIBUTION_KIND,
        channel: input.channel,
        sha256: input.sha256,
        destination: input.destination ?? null,
        contextType: input.contextType ?? null,
        contextId: input.contextId ?? null,
        signedUrlExpiresAt: input.signedUrlExpiresAt ? input.signedUrlExpiresAt.toISOString() : null,
        revocable: !isUnrevocable(input.channel),
    };

    try {
        await appendAuditEntry({
            tenantId: input.tenantId,
            userId: input.actorUserId ?? null,
            actorType: input.actorUserId ? 'USER' : 'SYSTEM',
            entity: 'FileRecord',
            entityId: input.fileRecordId,
            action: FILE_DISTRIBUTED_ACTION,
            detailsJson: details,
        });
        return true;
    } catch (err) {
        logger.error('file-distribution: ledger write failed — the exposure record is now incomplete', {
            component: 'file-distribution',
            channel: input.channel,
            fileRecordId: input.fileRecordId,
            tenantId: input.tenantId,
            err: err instanceof Error ? err : new Error(String(err)),
        });
        return false;
    }
}

/** Record a batch (one export, many files). Never throws. */
export async function recordFileDistributions(inputs: RecordDistributionInput[]): Promise<number> {
    let recorded = 0;
    for (const input of inputs) {
        // guardrail-allow: n+1 — one hash-chained append per file is the point:
        // the per-file entityId is what keeps the later exposure lookup an
        // indexed equality query instead of a JSON scan over batch payloads.
        if (await recordFileDistribution(input)) recorded += 1;
    }
    return recorded;
}
