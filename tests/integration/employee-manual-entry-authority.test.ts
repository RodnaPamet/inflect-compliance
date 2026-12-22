/**
 * What a hand-entered roster row may say, and who may say it.
 *
 * A TERMINATED row is what the leaver pass acts on, so recording one by hand
 * takes the key every leaver surface takes (`admin.tenant_lifecycle`), not the
 * roster key alone. And one address is one employee whatever its casing: the
 * link between an employee and a directory account is made on the folded
 * address, and two rows on it link to nothing.
 */
import { PrismaClient } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { getPermissionsForRole } from '@/lib/permissions';
import { createEmployee } from '@/app-layer/usecases/personnel';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();

const TENANT = 'employee-manual-entry';
const OTHER = 'employee-manual-entry-other';
const TENANTS = [TENANT, OTHER];
const CALLER_EMAIL = 'caller@employee-manual-entry.test';

let userId: string;

/** A custom role over READER that holds the roster key and no admin key. */
function rosterManager(): RequestContext {
    const readerSet = getPermissionsForRole('READER');
    return makeRequestContext('READER', {
        tenantId: TENANT,
        userId,
        appPermissions: { ...readerSet, personnel: { ...readerSet.personnel, manage: true } },
    });
}

async function clearOwnRows() {
    await prisma.employee.deleteMany({ where: { tenantId: { in: TENANTS } } });
    await deleteAuditRowsForTenants(prisma, TENANTS);
}

beforeAll(async () => {
    await clearOwnRows();
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    for (const id of TENANTS) await prisma.tenant.create({ data: { id, name: id, slug: id } });
    const emailHash = hashForLookup(CALLER_EMAIL);
    await prisma.user.deleteMany({ where: { emailHash } });
    userId = (await prisma.user.create({ data: { email: CALLER_EMAIL, emailHash } })).id;
});

beforeEach(clearOwnRows);

afterAll(async () => {
    await clearOwnRows();
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.user.deleteMany({ where: { emailHash: hashForLookup(CALLER_EMAIL) } });
    await prisma.$disconnect();
});

describe('recording a person who has left', () => {
    it.each<[string, () => RequestContext]>([
        ['a holder of the roster key alone', rosterManager],
        ['an ADMIN', () => makeRequestContext('ADMIN', { tenantId: TENANT, userId })],
    ])('is refused for %s, audited, and writes no row', async (_who, ctxFor) => {
        await expect(
            createEmployee(ctxFor(), { fullName: 'Pat Left', workEmail: 'pat@roster.test', status: 'TERMINATED' }),
        ).rejects.toMatchObject({ status: 403, details: { reason: 'TERMINATED_EMPLOYEE_IS_OWNER_TIER' } });

        expect(await prisma.employee.count({ where: { tenantId: TENANT } })).toBe(0);
        const denied = await prisma.auditLog.findMany({ where: { tenantId: TENANT, action: 'AUTHZ_DENIED' } });
        expect(denied).toHaveLength(1);
        expect(JSON.stringify(denied[0])).not.toContain('pat@roster.test');
        expect(JSON.stringify(denied[0])).not.toContain('Pat Left');
    });

    it('is accepted from an OWNER', async () => {
        const row = await createEmployee(makeRequestContext('OWNER', { tenantId: TENANT, userId }), {
            fullName: 'Pat Left',
            workEmail: 'pat@roster.test',
            status: 'TERMINATED',
        });
        expect(row).toMatchObject({ status: 'TERMINATED', source: 'MANUAL' });
    });

    it('leaves every other status to the roster key', async () => {
        for (const status of ['ACTIVE', 'ONBOARDING', 'OFFBOARDING', 'LEAVE'] as const) {
            await createEmployee(rosterManager(), { fullName: status, workEmail: `${status}@roster.test`, status });
        }
        expect(await prisma.employee.count({ where: { tenantId: TENANT } })).toBe(4);
    });
});

describe('one address is one employee', () => {
    it('refuses a second row for an address already on the roster in another casing', async () => {
        await prisma.employee.create({
            data: { tenantId: TENANT, fullName: 'Sam One', workEmail: 'Sam_One@Roster.test', source: 'HRIS' },
        });
        await expect(
            createEmployee(rosterManager(), { fullName: 'Sam Two', workEmail: 'sam_one@roster.test', status: 'ACTIVE' }),
        ).rejects.toMatchObject({ status: 409 });
        expect(await prisma.employee.count({ where: { tenantId: TENANT } })).toBe(1);
    });

    it('keeps one row when the two casings arrive together', async () => {
        const results = await Promise.allSettled(
            ['kim@roster.test', 'Kim@roster.test'].map((workEmail) =>
                createEmployee(rosterManager(), { fullName: 'Kim', workEmail, status: 'ACTIVE' }),
            ),
        );
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        expect(await prisma.employee.count({ where: { tenantId: TENANT } })).toBe(1);
    });

    it('stores the address as typed, and compares only within the workspace', async () => {
        await prisma.employee.create({ data: { tenantId: OTHER, fullName: 'Lee', workEmail: 'lee@roster.test' } });
        // `_` is a plain character here, never a pattern.
        await createEmployee(rosterManager(), { fullName: 'Lee X', workEmail: 'leexa@roster.test', status: 'ACTIVE' });
        await createEmployee(rosterManager(), { fullName: 'Lee Y', workEmail: 'lee_a@roster.test', status: 'ACTIVE' });
        const row = await createEmployee(rosterManager(), { fullName: 'Lee', workEmail: 'Lee@Roster.test', status: 'ACTIVE' });
        expect(row.workEmail).toBe('Lee@Roster.test');
    });
});
