/**
 * The seed's Client has a request the nightly security scan can find
 * (Infleqt Audit 5H, #6249).
 *
 * The scan's spider runs no JavaScript, and the request list is read by the
 * browser, so what counts is the HTML the server sends for the client home. The
 * page's own two reads are made here for the seeded person, and its component is
 * rendered as the server renders it, where no effect runs. Without a due date
 * the seeded request is on neither the dashboard nor My Day, and the scan would
 * read an empty home and go green.
 */
jest.mock('next/navigation', () => ({
    useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined, prefetch: () => undefined }),
    usePathname: () => '/t/scan/client',
    useSearchParams: () => new URLSearchParams(),
    useParams: () => ({}),
}));

import { randomUUID } from 'node:crypto';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import type { PrismaClient } from '@prisma/client';

import { getClientDashboard } from '@/app-layer/usecases/client-dashboard';
import { getClientMyDay } from '@/app-layer/usecases/evidence-request-my-day';
import { ClientRequestsClient } from '@/components/client/ClientRequestsClient';
import { hashForLookup } from '@/lib/security/encryption';
import { toPlainJson } from '@/lib/server/to-plain-json';

import { seedClientRequest } from '../../prisma/client-request-seed';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const T = `client-seed-${randomUUID().slice(0, 8)}`;

describeFn("the seed's client request", () => {
    const prisma: PrismaClient = prismaTestClient();
    const id = { partner: `${T}-partner`, client: `${T}-client` };

    beforeAll(async () => {
        await prisma.tenant.create({ data: { id: T, name: T, slug: T } });
        for (const userId of Object.values(id)) {
            const email = `${userId}@example.test`;
            await prisma.user.create({ data: { id: userId, email, emailHash: hashForLookup(email), name: userId } });
        }
        await prisma.tenantMembership.create({ data: { tenantId: T, userId: id.client, role: 'CLIENT', clientLevel: 'MANAGER' } });
    });

    afterAll(async () => {
        await prisma.auditEvidenceRequest.deleteMany({ where: { tenantId: T } });
        await prisma.audit.deleteMany({ where: { tenantId: T } });
        await prisma.tenantMembership.deleteMany({ where: { tenantId: T } });
        await deleteAuditRowsForTenants(prisma, [T]);
        await prisma.tenant.deleteMany({ where: { id: T } });
        await prisma.user.deleteMany({ where: { id: { in: Object.values(id) } } });
        await prisma.$disconnect();
    });

    it('is linked in the HTML the server sends for the client home, and is made once', async () => {
        const people = { tenantId: T, partnerId: id.partner, clientUserId: id.client };
        await seedClientRequest(prisma, people);
        await seedClientRequest(prisma, people);
        const [request, ...more] = await prisma.auditEvidenceRequest.findMany({ where: { tenantId: T } });
        expect(more).toEqual([]);

        const ctx = makeRequestContext('CLIENT', { tenantId: T, tenantSlug: T, userId: id.client, client: { level: 'MANAGER' } });
        const linksOf = async () => {
            const dashboard = toPlainJson(await getClientDashboard(ctx, { view: 'COMPANY' }));
            const myDay = toPlainJson(await getClientMyDay(ctx));
            const html = renderToString(createElement(ClientRequestsClient, { tenantSlug: T, dashboard, myDay }));
            return [...new Set([...html.matchAll(/href="([^"]*\/client\/requests\/[^"]*)"/g)].map((m) => m[1]))];
        };
        expect(await linksOf()).toEqual([`/t/${T}/client/requests/${request.id}`]);

        // The due date is what puts it there.
        await prisma.auditEvidenceRequest.update({ where: { id: request.id }, data: { dueDate: null } });
        expect(await linksOf()).toEqual([]);
    });
});
