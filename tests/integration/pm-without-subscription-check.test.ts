/**
 * The `pm-without-subscription` VM check counts the organizations the module's
 * reader would say hold it by their grant alone. Its SQL says that rule a second
 * time, so it is held to the reader's here: the statement is lifted out of
 * `deploy/vm-check/remote.sh` and run before and after a handful of
 * organizations, and moves by what `awaitsSubscription` answers for them.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { awaitsSubscription, offersCovering } from '@/lib/billing/module-plans';
import { prisma } from '@/lib/prisma';

import { REPO_ROOT } from '../helpers/repo-files';
import { DB_AVAILABLE } from './db-helper';

const describeFn = DB_AVAILABLE ? describe : describe.skip;

const SUITE = `pmleft-${randomUUID().slice(0, 8)}`;
const QUERY = readFileSync(path.join(REPO_ROOT, 'deploy/vm-check/remote.sh'), 'utf8')
    .split("<<'SQL'")
    .map((part) => part.split(/^SQL$/m)[0]!)
    .find((sql) => sql.includes('without_a_subscription'))!;

interface Organization {
    readonly module: 'PM' | 'CRM' | null;
    readonly revoked?: boolean;
    readonly offer?: 'PM' | 'CRM' | 'BUSINESS';
    readonly status?: 'ACTIVE' | 'ENDED';
    readonly workspace: 'live' | 'deleted' | 'none';
}

const ORGANIZATIONS: Readonly<Record<string, Organization>> = {
    'by its grant alone': { module: 'PM', workspace: 'live' },
    'with plans of other modules': { module: 'PM', offer: 'BUSINESS', status: 'ACTIVE', workspace: 'live' },
    'whose one workspace is deleted': { module: 'PM', workspace: 'deleted' },
    'with no workspace': { module: 'PM', workspace: 'none' },
    'with a subscription': { module: 'PM', offer: 'PM', status: 'ACTIVE', workspace: 'live' },
    'whose subscription ended': { module: 'PM', offer: 'PM', status: 'ENDED', workspace: 'live' },
    'whose grant was withdrawn': { module: 'PM', revoked: true, workspace: 'live' },
    'with another module': { module: 'CRM', offer: 'CRM', status: 'ACTIVE', workspace: 'live' },
    'with nothing': { module: null, workspace: 'live' },
};

async function counts(): Promise<Record<string, number>> {
    const rows = await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
        return tx.$queryRawUnsafe<Array<Record<string, bigint>>>(QUERY);
    });
    expect(rows).toHaveLength(1);
    return Object.fromEntries(Object.entries(rows[0]!).map(([k, v]) => [k, Number(v)]));
}

describeFn('the pm-without-subscription VM check', () => {
    afterAll(async () => {
        const mine = { slug: { startsWith: SUITE } };
        await prisma.tenant.updateMany({ where: mine, data: { deletedAt: new Date() } });
        await prisma.tenant.deleteMany({ where: mine });
        await prisma.organization.deleteMany({ where: mine });
        await prisma.$disconnect();
    });

    it('counts the live grants, those the reader calls unsold, and those of them somebody works in', async () => {
        const before = await counts();
        for (const [i, org] of Object.values(ORGANIZATIONS).entries()) {
            const slug = `${SUITE}-${i}`;
            const { id } = await prisma.organization.create({ data: { name: slug, slug } });
            if (org.module) {
                await prisma.organizationModuleGrant.create({ data: { organizationId: id, module: org.module, revokedAt: org.revoked ? new Date(Date.now() + 1_000) : null } });
            }
            if (org.offer && org.status) {
                await prisma.organizationModuleSubscription.create({
                    data: { organizationId: id, offer: org.offer, provider: 'OPERATOR', status: org.status, ...(org.status === 'ENDED' && { endedAt: new Date(), exportUntil: new Date() }), lastEventAt: new Date() },
                });
            }
            if (org.workspace !== 'none') {
                await prisma.tenant.create({ data: { slug, name: slug, organizationId: id, deletedAt: org.workspace === 'deleted' ? new Date() : null } });
            }
        }

        const holding = Object.values(ORGANIZATIONS).filter((o) => o.module === 'PM' && !o.revoked);
        const left = holding.filter((o) => awaitsSubscription('PM', o.offer ? [o.offer] : []));
        expect([holding.length, left.length]).toEqual([6, 4]);

        const after = await counts();
        expect(Object.fromEntries(Object.keys(after).map((k) => [k, after[k]! - before[k]!]))).toEqual({
            organizations_with_a_live_grant: holding.length,
            without_a_subscription: left.length,
            of_those_with_a_workspace: left.filter((o) => o.workspace === 'live').length,
        });
    });

    it('asks for the one offer that covers the module', () => {
        expect(offersCovering('PM')).toEqual(['PM']);
    });
});
