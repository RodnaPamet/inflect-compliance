/**
 * The seed's one open evidence request, asked of the audit firm's Client
 * (Infleqt Audit 5H, #6249), so the nightly security scan has a request page to
 * read and not the client home alone.
 *
 * The scan's spider runs no JavaScript: it follows the links in the HTML the
 * server sends. The request list is read by the browser, so a request is linked
 * there only from the dashboard and My Day, which list what is due soon. Hence
 * the due date, a few days after the seed runs.
 *
 * Idempotent: a workspace that holds an audit is left as it is.
 */
import type { PrismaClient } from '@prisma/client';

/** Inside My Day's seven days, and not so near that a slow run makes it late. */
export const CLIENT_REQUEST_SEED_DUE_DAYS = 5;

export async function seedClientRequest(
    prisma: PrismaClient,
    people: { tenantId: string; partnerId: string; clientUserId: string },
): Promise<void> {
    const { tenantId, partnerId, clientUserId } = people;
    if ((await prisma.audit.count({ where: { tenantId } })) > 0) return;
    const audit = await prisma.audit.create({ data: { tenantId, title: 'Financial statement audit', status: 'IN_PROGRESS' } });
    const now = new Date();
    const request = await prisma.auditEvidenceRequest.create({
        data: {
            tenantId,
            auditId: audit.id,
            number: 1,
            title: 'Trial balance at year end',
            description: 'The full trial balance, by account.',
            status: 'OPEN',
            // A due date is a day, kept as its UTC midnight.
            dueDate: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + CLIENT_REQUEST_SEED_DUE_DAYS)),
            createdByUserId: partnerId,
            openedByUserId: partnerId,
            openedAt: now,
        },
    });
    await prisma.auditEvidenceRequestRequester.create({ data: { tenantId, requestId: request.id, userId: partnerId } });
    await prisma.auditEvidenceRequestRequestee.create({ data: { tenantId, requestId: request.id, userId: clientUserId } });
}
