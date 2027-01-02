/** What a year's end writes, and the quickest way to a year whose activity report is filed (Inflect Business P35). */
import type { PrismaClient } from '@prisma/client';
import { createHash, randomUUID } from 'crypto';
import { decideErpActivityReport, prepareErpActivityReport, recordErpActivityNumber, submitErpActivityReport } from '@/app-layer/usecases/erp/year-end/activity-reports';
import type { RequestContext } from '@/app-layer/types';

type Q = { where: { tenantId: { in: string[] } } };

/** Children first: a decision and a worksheet rest on a statement set. */
export const yearEndTables = (prisma: PrismaClient) => [
    (q: Q) => prisma.erpOwnerDecision.deleteMany(q), (q: Q) => prisma.erpActivityReport.deleteMany(q), (q: Q) => prisma.erpYearInventory.deleteMany(q), (q: Q) => prisma.erpCitProfile.deleteMany(q),
];

export const proofOf = (reference: string) => ({ evidenceReference: reference, sha256: createHash('sha256').update(reference).digest('hex') });

/** A report somebody filed without a worksheet of ours: what the tax return waits for. */
export const activityNumberFor = (ctx: RequestContext, bookId: string, fiscalYear = 2026, now = new Date(`${fiscalYear + 1}-06-30T09:00:00Z`)) =>
    recordErpActivityNumber(ctx, bookId, { commandId: `act-${randomUUID()}`, fiscalYear, incomingNumber: `SYN-${fiscalYear}-1`, filedOn: `${fiscalYear + 1}-02-10`, proof: proofOf('DMS-NSI-1') }, now);

/** A worksheet one person prepares and submits and another approves. */
export async function approvedWorksheet(c: { bookId: string; owner: RequestContext; controller: RequestContext }, details: unknown, corrects?: string) {
    const made = await prepareErpActivityReport(c.owner, c.bookId, { commandId: `act-${randomUUID()}`, fiscalYear: 2026, details, ...(corrects ? { corrects } : {}) });
    const sent = await submitErpActivityReport(c.owner, c.bookId, made.id, { expectedVersion: made.version });
    return decideErpActivityReport(c.controller, c.bookId, sent.id, { expectedVersion: sent.version, decision: 'APPROVE' });
}
