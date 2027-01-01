/**
 * Moves one area of a company through the states a cutover gives it (Inflect
 * Business P27), so a suite can show what an act answers in each of them.
 */
import type { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import type { ErpArea, ErpEffectAct } from '@/lib/erp/cutover/areas';

export interface GatedCompany { readonly tenantId: string; readonly bookId: string; readonly ownerUserId: string; readonly controllerUserId: string }

export function effectGate(prisma: PrismaClient, company: GatedCompany) {
    const { tenantId, bookId, ownerUserId, controllerUserId } = company;
    const live = (domain: ErpArea) => prisma.erpCutoverDomain.findFirstOrThrow({ where: { tenantId, bookId, domain, domainState: { in: ['PLANNED', 'FROZEN', 'NATIVE'] } } });

    /** The former system does it again. */
    async function returned(domain: ErpArea): Promise<void> {
        const row = await live(domain);
        await prisma.erpCutoverDomain.update({
            where: { id: row.id },
            data: { domainState: 'RETURNED', returnedByUserId: controllerUserId, returnedAt: new Date(), returnedCode: 'OTHER', version: row.version + 1 },
        });
    }

    /** A new cutover of the area, frozen and not yet signed. */
    async function frozen(domain: ErpArea): Promise<void> {
        const last = await prisma.erpCutover.findFirst({ where: { tenantId, bookId }, orderBy: { cutoverNo: 'desc' }, select: { cutoverNo: true } });
        const key = `gate-${randomUUID()}`;
        const { id } = await prisma.erpCutover.create({
            data: { tenantId, bookId, cutoverNo: (last?.cutoverNo ?? 0) + 1, cutoverDay: new Date('2020-01-01T00:00:00.000Z'), createKey: key, createFingerprint: key, createdByUserId: ownerUserId },
        });
        const row = await prisma.erpCutoverDomain.create({ data: { tenantId, cutoverId: id, bookId, domain } });
        await prisma.erpCutover.update({ where: { id }, data: { cutoverStatus: 'FROZEN', frozenByUserId: controllerUserId, frozenAt: new Date(), freezeJson: {}, freezeHash: 'f'.repeat(64), version: 2 } });
        await prisma.erpCutoverDomain.update({ where: { id: row.id }, data: { domainState: 'FROZEN', version: 2 } });
    }

    /** The frozen cutover is signed and the area is ERP's again. */
    async function native(domain: ErpArea): Promise<void> {
        const row = await live(domain);
        const signed = { tenantId, cutoverId: row.cutoverId, signedHash: 'f'.repeat(64) };
        await prisma.erpCutoverSignature.createMany({ data: [{ ...signed, capacity: 'OWNER', signedByUserId: ownerUserId }, { ...signed, capacity: 'CONTROLLER', signedByUserId: controllerUserId }] });
        await prisma.erpCutoverDomain.update({
            where: { id: row.id }, data: { domainState: 'NATIVE', nativeFrom: new Date('2020-01-01T00:00:00.000Z'), nativeByUserId: ownerUserId, nativeAt: new Date(), version: 3 },
        });
        await prisma.erpCutover.update({ where: { id: row.cutoverId }, data: { cutoverStatus: 'ACTIVE', version: 3 } });
    }

    /**
     * Says that a workspace that already has a company is a rehearsal, or takes
     * it back. The database allows neither (a workspace is marked before its
     * first company, for good), so the triggers are off for this one write.
     */
    async function rehearsal(on: boolean): Promise<void> {
        await prisma.$transaction(async (tx) => {
            await tx.$executeRawUnsafe('SET LOCAL session_replication_role = replica');
            if (on) await tx.erpRehearsalWorkspace.create({ data: { tenantId, markedByUserId: ownerUserId } });
            else await tx.erpRehearsalWorkspace.deleteMany({ where: { tenantId } });
        });
    }

    /**
     * One act through every state: refused while the former system does it and
     * while the area is frozen, for what leaves also in a rehearsal, and done
     * once ERP is the writer. Answers what the act returned.
     */
    async function refusesUntilNative<T>(domain: ErpArea, act: ErpEffectAct, attempt: () => Promise<T>): Promise<T> {
        await returned(domain);
        expect(await refusalOf(attempt())).toEqual({ status: 409, reason: 'ERP_AUTHORITY_EXTERNAL', domain });
        await frozen(domain);
        expect(await refusalOf(attempt())).toEqual({ status: 409, reason: 'ERP_CUTOVER_FROZEN', domain });
        await native(domain);
        if (act === 'SEND') {
            await rehearsal(true);
            const refused = await refusalOf(attempt());
            await rehearsal(false);
            expect(refused).toEqual({ status: 409, reason: 'ERP_REHEARSAL_WORKSPACE', domain });
        }
        return attempt();
    }

    return { returned, frozen, native, rehearsal, refusesUntilNative };
}

/** What a refused act says, or `done`. */
export async function refusalOf(act: Promise<unknown>): Promise<unknown> {
    try {
        await act;
        return 'done';
    } catch (err) {
        const e = err as { status?: number; message?: string; details?: { reason?: string; domain?: string } };
        if (!e.details?.reason) return e.message;
        return { status: e.status, reason: e.details.reason, ...(e.details.domain ? { domain: e.details.domain } : {}) };
    }
}
