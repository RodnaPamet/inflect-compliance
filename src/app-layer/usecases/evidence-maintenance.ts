/**
 * Evidence maintenance jobs:
 * - Reconcile unlinked evidence
 * - Detect broken evidence (missing files)
 *
 * NOTE: These are background/cron operations that receive a raw tenantId
 * rather than a full RequestContext. They use withTenantDb to ensure
 * RLS enforcement via the app_user role + app.tenant_id session variable.
 */
import { appendAuditEntry } from '@/lib/audit/audit-writer';
import { withTenantDb } from '@/lib/db-context';

/**
 * Find FILE evidence not linked to any control after N minutes.
 * Emits EVIDENCE_UNLINKED_WARNING events for admin review.
 */
export async function reconcileUnlinkedEvidence(
    tenantId: string,
    olderThanMinutes: number = 60,
) {
    const cutoff = new Date(Date.now() - olderThanMinutes * 60_000);

    return withTenantDb(tenantId, async (db) => {
        const unlinked = await db.evidence.findMany({
            where: {
                tenantId,
                type: 'FILE',
                // Evidence↔Control is a many-to-many join now: "unlinked" means
                // the evidence has no control links at all.
                evidenceControlLinks: { none: {} },
                createdAt: { lt: cutoff },
                deletedAt: null,
            },
            select: { id: true, title: true, fileName: true, createdAt: true },
        });

        if (unlinked.length > 0) {
            for (const ev of unlinked) {
                await appendAuditEntry({
                    tenantId,
                    userId: null,
                    actorType: 'JOB',
                    entity: 'Evidence',
                    entityId: ev.id,
                    action: 'EVIDENCE_UNLINKED_WARNING',
                    details: JSON.stringify({
                        title: ev.title,
                        fileName: ev.fileName,
                        unlinkedSince: ev.createdAt,
                    }),
                });
            }
        }

        return { flagged: unlinked.length, items: unlinked };
    });
}

/**
 * Detect evidence records that reference missing/broken FileRecords.
 * Marks them for admin review.
 */
export async function detectBrokenEvidence(tenantId: string) {
    return withTenantDb(tenantId, async (db) => {
        const fileEvidence = await db.evidence.findMany({
            where: { tenantId, type: 'FILE', deletedAt: null },
        });

        const broken: Array<{ id: string; title: string | null; reason: string }> = [];

        for (const ev of fileEvidence) {
            const fileRecordId = ev.fileRecordId;
            if (!fileRecordId) {
                broken.push({ id: ev.id, title: ev.title, reason: 'missing_file_record_id' });
                continue;
            }

            const record = await db.fileRecord.findUnique({
                where: { id: fileRecordId },
                select: { status: true },
            });

            if (!record) {
                broken.push({ id: ev.id, title: ev.title, reason: 'file_record_not_found' });
            } else if (record.status === 'DELETED' || record.status === 'FAILED') {
                broken.push({ id: ev.id, title: ev.title, reason: `file_record_${record.status.toLowerCase()}` });
            }
        }

        if (broken.length > 0) {
            for (const b of broken) {
                await appendAuditEntry({
                    tenantId,
                    userId: null,
                    actorType: 'JOB',
                    entity: 'Evidence',
                    entityId: b.id,
                    action: 'EVIDENCE_BROKEN_DETECTED',
                    details: JSON.stringify({ title: b.title, reason: b.reason }),
                });
            }
        }

        return { broken: broken.length, items: broken };
    });
}
