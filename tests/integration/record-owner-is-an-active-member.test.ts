/**
 * A record's owner is an ACTIVE member of the record's own workspace, on the
 * writers that take the owner from the request: a new control, a new or
 * transferred treatment plan, and a new AI system.
 *
 * `User` is a global table, so the foreign key alone accepts any user id, and
 * every reader of the record is then shown that user's name and address.
 */
import { PrismaClient, Role } from '@prisma/client';

import { prismaTestClient } from '../helpers/db';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { createControl } from '@/app-layer/usecases/control';
import { createAiSystem } from '@/app-layer/usecases/ai-system';
import { createTreatmentPlan, transferTreatmentPlanOwnership } from '@/app-layer/usecases/risk-treatment-plan';
import type { RequestContext } from '@/app-layer/types';

const prisma: PrismaClient = prismaTestClient();

const HOME = 'record-owner-home';
const OTHER = 'record-owner-other';
const TENANTS = [HOME, OTHER];
const EMAILS = ['editor', 'colleague', 'left', 'outsider'].map((n) => `${n}@record-owner.test`);

let ctx: RequestContext;
let riskId: string;
const people: Record<string, string> = {};

async function clearOwnRows() {
    const where = { tenantId: { in: TENANTS } };
    await prisma.riskTreatmentPlan.deleteMany({ where });
    await prisma.aiSystemRequirementLink.deleteMany({ where });
    await prisma.aiSystem.deleteMany({ where });
    await prisma.control.deleteMany({ where });
    await prisma.controlKeySequence.deleteMany({ where });
    await prisma.risk.deleteMany({ where });
    await prisma.tenantMembership.deleteMany({ where });
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.user.deleteMany({ where: { emailHash: { in: EMAILS.map((e) => hashForLookup(e)) } } });
}

beforeAll(async () => {
    await clearOwnRows();
    for (const id of TENANTS) await prisma.tenant.create({ data: { id, name: id, slug: id } });
    for (const email of EMAILS) {
        const user = await prisma.user.create({ data: { email, emailHash: hashForLookup(email) } });
        people[email.split('@')[0]] = user.id;
    }
    await prisma.tenantMembership.createMany({
        data: [
            { tenantId: HOME, userId: people.editor, role: Role.EDITOR },
            { tenantId: HOME, userId: people.colleague, role: Role.READER },
            { tenantId: HOME, userId: people.left, role: Role.EDITOR, status: 'DEACTIVATED' },
            { tenantId: OTHER, userId: people.outsider, role: Role.EDITOR },
        ],
    });
    ctx = makeRequestContext('EDITOR', { tenantId: HOME, tenantSlug: HOME, userId: people.editor });
    riskId = (await prisma.risk.create({ data: { tenantId: HOME, title: 'Supplier outage' } })).id;
});

afterAll(async () => {
    await clearOwnRows();
    await prisma.$disconnect();
});

const inAMonth = () => new Date(Date.now() + 30 * 86_400_000);

const planOwnedBy = async (ownerUserId: string) =>
    (await createTreatmentPlan(ctx, { riskId, strategy: 'MITIGATE', ownerUserId, targetDate: inAMonth() })).treatmentPlanId;

/** Each writer under test, answering the owner the stored row ends up with. */
const WRITERS: ReadonlyArray<readonly [string, (ownerUserId: string) => Promise<string | null>]> = [
    ['a new control', async (ownerUserId) => {
        const control = await createControl(ctx, { name: 'Access reviews', ownerUserId });
        return (await prisma.control.findUniqueOrThrow({ where: { id: control.id } })).ownerUserId;
    }],
    ['a new treatment plan', async (ownerUserId) => {
        const id = await planOwnedBy(ownerUserId);
        return (await prisma.riskTreatmentPlan.findUniqueOrThrow({ where: { id } })).ownerUserId;
    }],
    ['a transferred treatment plan', async (newOwnerUserId) => {
        const id = await planOwnedBy(people.editor);
        await transferTreatmentPlanOwnership(ctx, id, { newOwnerUserId, reason: 'Handover to a colleague' });
        return (await prisma.riskTreatmentPlan.findUniqueOrThrow({ where: { id } })).ownerUserId;
    }],
    ['a new AI system', async (ownerUserId) => {
        const system = await createAiSystem(ctx, { name: 'Ticket triage', deploymentRole: 'DEPLOYER', ownerUserId });
        return (await prisma.aiSystem.findUniqueOrThrow({ where: { id: system.id } })).ownerUserId;
    }],
];

const rowsWithOwner = async (ownerUserId: string) => {
    const where = { ownerUserId };
    return (await prisma.control.count({ where }))
        + (await prisma.riskTreatmentPlan.count({ where }))
        + (await prisma.aiSystem.count({ where }));
};

describe.each(WRITERS)('the owner of %s', (_label, write) => {
    it.each([
        ['belongs to another workspace', 'outsider'],
        ['has left this one', 'left'],
    ])('is refused when the person %s, and nothing is stored', async (_why, who) => {
        await expect(write(people[who])).rejects.toMatchObject({ status: 400, message: 'INVALID_OWNER' });
        expect(await rowsWithOwner(people[who])).toBe(0);
    });

    it('is accepted when the person is an active member, whatever their role', async () => {
        expect(await write(people.colleague)).toBe(people.colleague);
    });
});

it('a control and an AI system may still have no owner', async () => {
    await expect(createControl(ctx, { name: 'Unowned control' })).resolves.toMatchObject({ ownerUserId: null });
    await expect(createAiSystem(ctx, { name: 'Unowned system', deploymentRole: 'DEPLOYER' })).resolves.toBeTruthy();
});
