/**
 * Two workspaces of one audit firm and one of a company in Inflect Compliance,
 * each with an audit in progress and a client's file, and a way to import a stock
 * list into them without a file (Infleqt Audit 7b). Whoever uses it mocks the job
 * queue, the quiet hours and the disk room, as `helpers/dataset-work.ts` says.
 */
import { createHash, randomUUID } from 'crypto';
import { Role, type PrismaClient } from '@prisma/client';
import { makeRequestContext } from './make-context';
import { deleteAuditRowsForTenants } from './audit-cleanup';
import type { ListLine } from './inventory-draw-reference';
import { hashForLookup } from '@/lib/security/encryption';
import { runInTenantContext } from '@/lib/db-context';
import { DATASET_KIND_SPECS } from '@/lib/audit-datasets/kinds';
import { AuditDatasetRepository, type CanonicalLine } from '@/app-layer/repositories/AuditDatasetRepository';
import { loadDataset } from '@/app-layer/services/audit-dataset-loader';
import { summariseDataset } from '@/app-layer/services/audit-dataset-summary';
import type { RequestContext } from '@/app-layer/types';

export type StockLine = ListLine & { itemName?: string | null; productGroup?: string | null };

export function inventoryWorld(prisma: PrismaClient) {
    const run = `cnt${randomUUID().slice(0, 8)}`;
    const [A, B, COMPLIANCE] = [`${run}-a`, `${run}-b`, `${run}-c`];
    const tenants = [A, B, COMPLIANCE];
    const [FIRM, COMPANY] = [`${run}-firm`, `${run}-company`];
    const people: Record<'ann' | 'boris', string> = { ann: '', boris: '' };
    const emails = { ann: `ann@${run}.test`, boris: `boris@${run}.test` };
    const at: Record<string, { audit: string; request: string; item: string }> = {};

    const ctxOf = (tenantId = A, role: Role = Role.ADMIN, overrides: Partial<RequestContext> = {}) => makeRequestContext(role, { tenantId, tenantSlug: tenantId, userId: people.ann, ...overrides });

    async function clearWork() {
        await prisma.auditInventoryCount.deleteMany({ where: { tenantId: { in: tenants } } });
        await prisma.auditDataset.deleteMany({ where: { tenantId: { in: tenants } } });
        await prisma.audit.updateMany({ where: { tenantId: { in: tenants } }, data: { status: 'IN_PROGRESS' } });
    }
    async function clear() {
        await clearWork();
        await prisma.audit.deleteMany({ where: { tenantId: { in: tenants } } });
        await prisma.evidence.deleteMany({ where: { tenantId: { in: tenants } } });
        await prisma.auditDatasetMapping.deleteMany({ where: { tenantId: { in: tenants } } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: { in: tenants } } });
        await prisma.fileRecord.deleteMany({ where: { tenantId: { in: tenants } } });
        await prisma.notification.deleteMany({ where: { tenantId: { in: tenants } } });
        await deleteAuditRowsForTenants(prisma, tenants);
        await prisma.tenant.deleteMany({ where: { id: { in: tenants } } });
        await prisma.organization.deleteMany({ where: { id: { in: [FIRM, COMPANY] } } });
        await prisma.user.deleteMany({ where: { emailHash: { in: Object.values(emails).map(hashForLookup) } } });
    }
    async function make() {
        for (const [who, name] of [['ann', 'Ann Auditor'], ['boris', 'Борис Преброител']] as const) {
            people[who] = (await prisma.user.create({ data: { email: emails[who], emailHash: hashForLookup(emails[who]), name } })).id;
        }
        await prisma.organization.create({ data: { id: FIRM, name: FIRM, slug: FIRM, productEdition: 'AUDIT' } });
        await prisma.organization.create({ data: { id: COMPANY, name: COMPANY, slug: COMPANY } });
        for (const tenantId of tenants) {
            await prisma.tenant.create({ data: { id: tenantId, name: `${tenantId} Ltd`, slug: tenantId, organizationId: tenantId === COMPLIANCE ? COMPANY : FIRM } });
            const audit = await prisma.audit.create({ data: { tenantId, title: 'FY2025', status: 'IN_PROGRESS' } });
            const request = await prisma.auditEvidenceRequest.create({ data: { tenantId, auditId: audit.id, number: 1, title: 'Stock', status: 'OPEN', openedAt: new Date(), openedByUserId: people.ann, createdByUserId: people.ann } });
            const file = await prisma.fileRecord.create({
                data: { tenantId, pathKey: `tenants/${tenantId}/${randomUUID()}`, originalName: 'stock.csv', mimeType: 'text/csv', sizeBytes: 10, sha256: 'a'.repeat(64), status: 'STORED', uploadedByUserId: people.ann },
            });
            const item = await prisma.auditEvidenceRequestClientItem.create({ data: { tenantId, requestId: request.id, kind: 'FILE', fileRecordId: file.id, title: 'stock.csv', addedByUserId: people.ann } });
            at[tenantId] = { audit: audit.id, request: request.id, item: item.id };
        }
    }

    /** A stock list with these lines, imported and added up. Line 1 of the file is its headers. Each is a file of its own, but for a `file` said to be the same. */
    async function stockList(lines: readonly StockLine[], { tenantId = A, label = 'Stock', day = '2025-12-31', file = randomUUID() as string, sheet = null as string | null } = {}): Promise<string> {
        const columns = DATASET_KIND_SPECS.STOCK_LIST.columns;
        const present = columns.filter((column) => lines.some((line) => (line as unknown as Record<string, unknown>)[column] !== undefined));
        const { id } = await prisma.auditDataset.create({
            data: {
                tenantId,
                auditId: at[tenantId]!.audit,
                requestId: at[tenantId]!.request,
                sourceItemId: at[tenantId]!.item,
                datasetKind: 'STOCK_LIST',
                label,
                sourceFileName: 'stock.csv',
                sourceFileBytes: 10,
                sourceFileSha256: createHash('sha256').update(file).digest('hex'),
                sourceFileKind: sheet === null ? 'csv' : 'xlsx',
                sheetName: sheet,
                readingJson: {},
                mappingJson: {},
                presentColumns: present,
                currency: present.includes('unitCost') ? 'EUR' : null,
                periodEnd: new Date(day),
                createdByUserId: people.ann,
            },
        });
        const holder = randomUUID();
        await runInTenantContext(ctxOf(tenantId), (db) => AuditDatasetRepository.takeLease(db, { tenantId }, id, holder));
        const canonical: CanonicalLine[] = lines.map((line, n) => ({ lineNo: n + 2, values: columns.map((column) => ((line as unknown as Record<string, string | null>)[column] ?? null)) }));
        const loaded = await loadDataset(ctxOf(tenantId), id, holder, {
            async *lines() {
                yield* canonical;
            },
            seen: () => ({ leftOutAbove: 0, leftOutBelow: 0, leftOutOfPeriod: 0, roundedCells: {} }),
        });
        expect(loaded).toEqual({ status: 'COMPLETE' });
        await prisma.auditDataset.updateMany({ where: { id, leaseHolder: { not: null } }, data: { leaseHolder: null, leaseExpiresAt: null } });
        expect(await summariseDataset({ tenantId, datasetId: id })).toEqual({ status: 'READY' });
        return id;
    }

    return { A, B, COMPLIANCE, tenants, people, at, ctxOf, make, clear, clearWork, stockList };
}

/** What a refusal says: its status and its reason. Null: there was none. */
export async function refusal(p: Promise<unknown>): Promise<[number | undefined, string | null] | null> {
    const err = await p.then(
        () => null,
        (e: unknown) => e as { status?: number; details?: { reason?: string } },
    );
    return err && [err.status, err.details?.reason ?? null];
}
/** Everything a refusal carries besides its sentence. */
export async function refusalDetails(p: Promise<unknown>): Promise<Record<string, unknown> | undefined> {
    return p.then(
        () => undefined,
        (e: { details?: Record<string, unknown> }) => e.details,
    );
}
