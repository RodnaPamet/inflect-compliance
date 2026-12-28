/**
 * An audit firm's client workspaces with files a client sent, for suites that
 * import them whole (Infleqt Audit 6H). The files stand in the local store
 * itself, so another process reads the same bytes.
 */
import { createHash, randomUUID } from 'crypto';
import { mkdirSync, rmSync, writeFileSync } from 'fs';
import path from 'path';
import { Role, type PrismaClient } from '@prisma/client';

import { deleteAuditRowsForTenants } from './audit-cleanup';
import { makeRequestContext } from './make-context';
import { AuditDatasetStartSchema } from '@/app-layer/schemas/audit-dataset.schemas';
import { startImport } from '@/app-layer/usecases/audit-dataset-import';
import { hashForLookup } from '@/lib/security/encryption';
import { localStorageRoot } from '@/lib/storage/local-provider';

export const SALES = ['itemCode', 'onDate', 'quantity', 'amount'] as const;
export const csvOf = (...lines: readonly (readonly (string | number)[])[]) => lines.map((cells) => cells.join(';')).join('\r\n') + '\r\n';

export interface StatedImport {
    headers?: readonly string[];
    datasetKind?: string;
    periodStart?: string | null;
    sheet?: string;
    dayFormat?: string | null;
}

export async function clientDataWorld(prisma: PrismaClient, count = 1) {
    const run = `cd${randomUUID().slice(0, 8)}`;
    const tenants = Array.from({ length: count }, (_, i) => `${run}-${i}`);
    const emails = [`person@${run}.test`, `client@${run}.test`];
    const [person, client] = await Promise.all(emails.map(async (email) => (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: email } })).id)) as [string, string];
    await prisma.organization.create({ data: { id: run, name: run, slug: run, productEdition: 'AUDIT' } });

    const newAudit = async (tenantId: string) => (await prisma.audit.create({ data: { tenantId, title: 'FY2025', status: 'IN_PROGRESS' } })).id;
    const audits: Record<string, string> = {};
    for (const id of tenants) {
        await prisma.tenant.create({ data: { id, name: id, slug: id, organizationId: run } });
        await prisma.tenantMembership.create({ data: { tenantId: id, userId: person, role: Role.ADMIN, status: 'ACTIVE' } });
        audits[id] = await newAudit(id);
    }
    const ctxOf = (tenantId: string) => makeRequestContext(Role.ADMIN, { tenantId, tenantSlug: tenantId, userId: person });
    const pathOf = (pathKey: string) => path.join(localStorageRoot(), pathKey);
    let number = 0;

    /** A client's file on an accepted request. */
    async function sent(tenantId: string, bytes: Buffer | string, { name = 'secret-name.csv', auditId = audits[tenantId]! } = {}) {
        const body = Buffer.from(bytes);
        const pathKey = `tenants/${tenantId}/${randomUUID()}`;
        mkdirSync(path.dirname(pathOf(pathKey)), { recursive: true });
        writeFileSync(pathOf(pathKey), body);
        const file = await prisma.fileRecord.create({
            data: { tenantId, pathKey, storageProvider: 'local', originalName: name, mimeType: 'text/csv', sizeBytes: body.length, sha256: createHash('sha256').update(body).digest('hex'), status: 'STORED', uploadedByUserId: client },
        });
        const evidence = await prisma.evidence.create({ data: { tenantId, title: name, type: 'FILE', fileRecordId: file.id } });
        const request = await prisma.auditEvidenceRequest.create({ data: { tenantId, auditId, number: ++number, title: 'Sales', status: 'OPEN', openedAt: new Date(), openedByUserId: person, createdByUserId: person } });
        const item = await prisma.auditEvidenceRequestClientItem.create({ data: { tenantId, requestId: request.id, kind: 'FILE', fileRecordId: file.id, title: name, addedByUserId: client } });
        await prisma.auditEvidenceRequestClientItem.update({ where: { id: item.id }, data: { promotedAt: new Date(), promotedEvidenceId: evidence.id } });
        await prisma.auditEvidenceRequest.update({ where: { id: request.id }, data: { status: 'SUBMITTED', submittedAt: new Date(), submittedByUserId: client } });
        await prisma.auditEvidenceRequest.update({ where: { id: request.id }, data: { status: 'ACCEPTED', decidedAt: new Date(), decidedByUserId: person } });
        return { itemId: item.id, path: pathOf(pathKey), requestId: request.id };
    }

    /** Its import, waiting for a worker. */
    async function start(tenantId: string, itemId: string, { headers = SALES, datasetKind = 'SALES_LINES', periodStart = '2025-01-01', sheet, dayFormat = 'dd.mm.yyyy' }: StatedImport = {}): Promise<string> {
        const mapping = Object.fromEntries(headers.map((header, i) => [header, { column: i + 1, header }]));
        const vatBasis = datasetKind === 'SALES_LINES' ? 'EXCLUDED' : null;
        const stated = { itemId, datasetKind, label: 'Secret label', sheet, periodStart, periodEnd: '2025-12-31', currency: 'EUR', vatBasis, mapping, reading: { headerLine: 1, dayFormat } };
        return (await startImport(ctxOf(tenantId), AuditDatasetStartSchema.parse(stated))).id;
    }

    async function clearDatasets() {
        await prisma.notification.deleteMany({ where: { tenantId: { in: tenants } } });
        await prisma.auditDatasetMapping.deleteMany({ where: { tenantId: { in: tenants } } });
        await prisma.auditDataset.deleteMany({ where: { tenantId: { in: tenants } } });
    }

    async function remove() {
        const where = { tenantId: { in: tenants } };
        await clearDatasets();
        await prisma.audit.deleteMany({ where });
        await prisma.evidence.deleteMany({ where });
        await prisma.fileRecord.deleteMany({ where });
        await prisma.tenantMembership.deleteMany({ where });
        await deleteAuditRowsForTenants(prisma, tenants);
        await prisma.tenant.deleteMany({ where: { id: { in: tenants } } });
        await prisma.organization.delete({ where: { id: run } });
        await prisma.user.deleteMany({ where: { id: { in: [person, client] } } });
        for (const id of tenants) rmSync(pathOf(`tenants/${id}`), { recursive: true, force: true });
    }

    return { tenants, audits, person, ctxOf, newAudit, sent, start, clearDatasets, remove };
}

export type ClientDataWorld = Awaited<ReturnType<typeof clientDataWorld>>;
