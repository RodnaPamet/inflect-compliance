/**
 * A company whose cutover to ERP is already over (Inflect Business P27), for
 * the suites that issue, pay, file, pay people or keep stock. ERP does none of
 * that for a book until its area was changed over, so a suite about anything
 * else starts from here. The rows take every step the database asks for: frozen
 * records, the owner's and the controller's signatures, then each area.
 */
import type { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { ERP_AREAS, type ErpArea } from '@/lib/erp/cutover/areas';

/** Every table of the cutover, children first, for a suite's own clean-up. */
export const erpCutoverTables = (prisma: PrismaClient) => [
    (q: { where: { tenantId: { in: string[] } } }) => prisma.erpCutoverSignature.deleteMany(q),
    (q: { where: { tenantId: { in: string[] } } }) => prisma.erpCutoverItem.deleteMany(q),
    (q: { where: { tenantId: { in: string[] } } }) => prisma.erpCutoverDomain.deleteMany(q),
    (q: { where: { tenantId: { in: string[] } } }) => prisma.erpCutover.deleteMany(q),
];

export async function openErpAreas(
    prisma: PrismaClient,
    input: { tenantId: string; bookId: string; ownerUserId: string; controllerUserId: string; from?: string; areas?: readonly ErpArea[]; tryInRehearsal?: true },
): Promise<string | null> {
    const { tenantId, bookId, ownerUserId, controllerUserId } = input;
    // A rehearsal's areas are open already, and the database keeps it from ever changing over.
    if (!input.tryInRehearsal && await prisma.erpRehearsalWorkspace.findUnique({ where: { tenantId }, select: { tenantId: true } })) return null;
    const day = new Date(`${input.from ?? '2020-01-01'}T00:00:00.000Z`);
    const at = new Date();
    const hash = 'c'.repeat(64);
    const last = await prisma.erpCutover.findFirst({ where: { tenantId, bookId }, orderBy: { cutoverNo: 'desc' }, select: { cutoverNo: true } });
    return prisma.$transaction(async (tx) => {
        const key = `fixture-${randomUUID()}`;
        const cutover = await tx.erpCutover.create({ data: { tenantId, bookId, cutoverNo: (last?.cutoverNo ?? 0) + 1, cutoverDay: day, createKey: key, createFingerprint: key, createdByUserId: ownerUserId } });
        const areas = input.areas ?? ERP_AREAS;
        await tx.erpCutoverDomain.createMany({ data: areas.map((domain) => ({ tenantId, cutoverId: cutover.id, bookId, domain })) });
        await tx.erpCutover.update({ where: { id: cutover.id }, data: { cutoverStatus: 'FROZEN', frozenByUserId: controllerUserId, frozenAt: at, freezeJson: {}, freezeHash: hash, version: 2 } });
        await tx.erpCutoverDomain.updateMany({ where: { cutoverId: cutover.id }, data: { domainState: 'FROZEN', version: 2 } });
        await tx.erpCutoverSignature.createMany({
            data: [{ tenantId, cutoverId: cutover.id, capacity: 'OWNER', signedHash: hash, signedByUserId: ownerUserId }, { tenantId, cutoverId: cutover.id, capacity: 'CONTROLLER', signedHash: hash, signedByUserId: controllerUserId }],
        });
        await tx.erpCutoverDomain.updateMany({ where: { cutoverId: cutover.id }, data: { domainState: 'NATIVE', nativeFrom: day, nativeByUserId: ownerUserId, nativeAt: at, version: 3 } });
        await tx.erpCutover.update({ where: { id: cutover.id }, data: { cutoverStatus: 'ACTIVE', version: 3 } });
        return cutover.id;
    });
}
