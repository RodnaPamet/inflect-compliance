/**
 * The PM scale seed's firms (Islestone module 8.4h), so the list's "Waiting on" naming a
 * firm reads a workspace that works with some: forty of them, every fifth person from one,
 * and three open items in a hundred that wait on one (`firmOf`, written with the items: a
 * wait set afterwards would leave a dead row behind every one).
 */
import { runWithAuditContext } from '@/lib/audit-context';
import { firmNameHash } from '@/lib/pm/firms/name-hash';
import { prisma } from '@/lib/prisma';

import { stream, type Rng } from './random';

const FIRMS = 40;
/** The share of the open items on nobody's answer that wait on a firm. */
export const WAITING_ON_FIRM = 0.03;

/** The firms of a workspace, written once, when it holds none, before its items; returns their ids. */
export async function ensureFirms(tenantId: string, slug: string, writerIds: readonly string[]): Promise<string[]> {
    const existing = await prisma.firm.findMany({ where: { tenantId }, orderBy: { id: 'asc' }, select: { id: true }, take: FIRMS });
    if (existing.length > 0) return existing.map((f) => f.id);
    const rng = stream(slug, 'firms');
    const createdByUserId = writerIds[0]!;
    const firms = Array.from({ length: FIRMS }, (_, i) => {
        const firmName = `Seeded firm ${i + 1}`;
        return { id: rng.id(), tenantId, firmName, nameHash: firmNameHash(tenantId, firmName), createdByUserId };
    });
    const people = writerIds.filter((_, i) => i % 5 === 1).map((userId) => ({ tenantId, userId, firmId: rng.pick(firms).id, addedById: createdByUserId }));
    // Through the client, which encrypts each name under the workspace's own key.
    await runWithAuditContext({ tenantId, source: 'pm-seed-scale' }, async () => {
        await prisma.firm.createMany({ data: firms });
        await prisma.firmMember.createMany({ data: people });
    });
    await prisma.$executeRawUnsafe('VACUUM (ANALYZE, PARALLEL 0) "pm"."Firm"');
    return firms.map((f) => f.id);
}

/** The firm an open item waits on, or none. */
export const firmOf = (rng: Rng, firmIds: readonly string[]): string | null => (firmIds.length > 0 && rng.chance(WAITING_ON_FIRM) ? rng.pick(firmIds) : null);

/** What the firms promise, as problems (none when they hold). */
export async function verifyFirms(tenantId: string, slug: string, openItems: number): Promise<string[]> {
    const problems: string[] = [];
    const firms = await prisma.firm.count({ where: { tenantId } });
    if (firms !== FIRMS) problems.push(`${slug} has ${firms} firms, the seed ${FIRMS}`);
    const waiting = await prisma.workItem.count({ where: { tenantId, waitingOnFirmId: { not: null } } });
    const expected = openItems * WAITING_ON_FIRM;
    // Half of it either way; of the few in a small workspace, what chance alone may do.
    if (Math.abs(waiting - expected) > Math.max(expected * 0.5, 3 * Math.sqrt(expected))) problems.push(`${slug} has ${waiting} items waiting on a firm, about ${Math.round(expected)} expected`);
    return problems;
}
